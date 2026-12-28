import * as cdk from 'aws-cdk-lib';
import * as athena from 'aws-cdk-lib/aws-athena';
import * as glue from 'aws-cdk-lib/aws-glue';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import * as fs from 'fs';
import * as path from 'path';

export interface DataLakeStackProps extends cdk.StackProps {
  /** Days to keep original trip uploads. Account deletion removes a user's objects immediately. */
  rawRetentionDays: number;
  /** Create an IAM user + access key so an API hosted outside AWS (Railway) can write uploads. */
  externalWriter: boolean;
}

/**
 * DriverMemory data lake: where every synced trip lands for analytics and model training.
 *
 *   s3://<bucket>/raw/phone_trip_v1/tenant=…/driver=…/date=…/<trip>.json.gz   written by the API
 *   s3://<bucket>/prepared/…                                                 training snapshots (Athena UNLOAD)
 *   s3://<bucket>/athena-results/…                                           query output (30-day expiry)
 *
 * A daily Glue crawler catalogs raw trips; Athena turns them into per-trip features and per-sample signals.
 */
export class DataLakeStack extends cdk.Stack {
  readonly bucket: s3.Bucket;
  readonly key: kms.Key;

  constructor(scope: Construct, id: string, props: DataLakeStackProps) {
    super(scope, id, props);
    const retain = cdk.RemovalPolicy.RETAIN;

    this.key = new kms.Key(this, 'DataLakeKey', {
      alias: 'alias/drivermemory-data-lake',
      enableKeyRotation: true,
      removalPolicy: retain,
    });

    this.bucket = new s3.Bucket(this, 'DataLakeBucket', {
      bucketName: `drivermemory-data-${this.account}-${this.region}`,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.key,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      enforceSSL: true,
      versioned: false,
      removalPolicy: retain,
      lifecycleRules: [
        { id: 'raw-retention', prefix: 'raw/', expiration: cdk.Duration.days(props.rawRetentionDays) },
        { id: 'athena-results', prefix: 'athena-results/', expiration: cdk.Duration.days(30) },
        { id: 'abort-multipart', abortIncompleteMultipartUploadAfter: cdk.Duration.days(1) },
      ],
    });

    // ---------- Writer for an API hosted outside AWS (Railway) ----------
    if (props.externalWriter) {
      const writer = new iam.User(this, 'ExternalApiWriter', { userName: 'drivermemory-api-writer' });
      writer.addToPolicy(new iam.PolicyStatement({
        actions: ['s3:PutObject', 's3:DeleteObject', 's3:DeleteObjectVersion'],
        resources: [this.bucket.arnForObjects('raw/*')],
      }));
      writer.addToPolicy(new iam.PolicyStatement({
        actions: ['s3:ListBucket', 's3:ListBucketVersions'],
        resources: [this.bucket.bucketArn],
        conditions: { StringLike: { 's3:prefix': ['raw/*'] } },
      }));
      this.key.grantEncryptDecrypt(writer);
      const accessKey = new iam.AccessKey(this, 'ExternalApiWriterKey', { user: writer });
      const secret = new secretsmanager.Secret(this, 'ExternalApiWriterSecret', {
        secretName: 'drivermemory/api-writer-access-key',
        description: 'Access key for the API host (Railway) to write trip uploads to the data lake',
        secretObjectValue: {
          AWS_ACCESS_KEY_ID: cdk.SecretValue.unsafePlainText(accessKey.accessKeyId),
          AWS_SECRET_ACCESS_KEY: accessKey.secretAccessKey,
        },
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });
      new cdk.CfnOutput(this, 'ApiWriterSecretName', {
        value: secret.secretName,
        description: 'aws secretsmanager get-secret-value --secret-id <this> → paste both keys into Railway variables',
      });
    }

    // ---------- Catalog: Glue database + daily crawler over raw trips ----------
    const database = new glue.CfnDatabase(this, 'Database', {
      catalogId: this.account,
      databaseInput: { name: 'drivermemory', description: 'DriverMemory trip data for analytics and training' },
    });

    const crawlerRole = new iam.Role(this, 'CrawlerRole', {
      assumedBy: new iam.ServicePrincipal('glue.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSGlueServiceRole')],
    });
    this.bucket.grantRead(crawlerRole, 'raw/*');
    this.key.grantDecrypt(crawlerRole);

    const crawler = new glue.CfnCrawler(this, 'RawTripsCrawler', {
      name: 'drivermemory-raw-trips',
      role: crawlerRole.roleArn,
      databaseName: 'drivermemory',
      tablePrefix: 'raw_',
      targets: { s3Targets: [{ path: `s3://${this.bucket.bucketName}/raw/phone_trip_v1/` }] },
      schedule: { scheduleExpression: 'cron(15 6 * * ? *)' }, // daily 06:15 UTC
      schemaChangePolicy: { updateBehavior: 'UPDATE_IN_DATABASE', deleteBehavior: 'DEPRECATE_IN_DATABASE' },
      recrawlPolicy: { recrawlBehavior: 'CRAWL_EVERYTHING' },
      configuration: JSON.stringify({ Version: 1.0, Grouping: { TableGroupingPolicy: 'CombineCompatibleSchemas' } }),
    });
    crawler.addResourceDependency(database);

    // ---------- Athena workgroup + saved queries ----------
    const workgroup = new athena.CfnWorkGroup(this, 'Workgroup', {
      name: 'drivermemory',
      recursiveDeleteOption: true,
      workGroupConfiguration: {
        enforceWorkGroupConfiguration: true,
        publishCloudWatchMetricsEnabled: true,
        bytesScannedCutoffPerQuery: 10 * 1024 ** 3,
        resultConfiguration: {
          outputLocation: `s3://${this.bucket.bucketName}/athena-results/`,
          encryptionConfiguration: { encryptionOption: 'SSE_KMS', kmsKey: this.key.keyArn },
        },
      },
    });

    const sqlDir = path.join(__dirname, '..', '..', 'ml', 'athena');
    const sql = (file: string) => fs.readFileSync(path.join(sqlDir, file), 'utf8').replace(/\$\{BUCKET\}/g, this.bucket.bucketName);
    for (const [name, file, description] of [
      ['01-create-trip-features-view', '01_trip_features_view.sql', 'Per-trip driving features from raw phone trips (run once, re-run after schema changes)'],
      ['02-unload-training-snapshot', '02_unload_training_snapshot.sql', 'Write a Parquet training snapshot to prepared/ (replace RUN_ID)'],
      ['03-create-trip-samples-view', '03_trip_samples_view.sql', 'Per-sample signals from raw phone trips (run once, re-run after schema changes)'],
      ['04-unload-trip-samples', '04_unload_trip_samples.sql', 'Write a per-sample Parquet snapshot to prepared/ (replace RUN_ID)'],
    ] as const) {
      const query = new athena.CfnNamedQuery(this, `Query${name.slice(0, 2)}`, {
        name,
        description,
        database: 'drivermemory',
        workGroup: workgroup.name,
        queryString: sql(file),
      });
      query.addResourceDependency(workgroup);
      query.addResourceDependency(database);
    }

    // ---------- Read access for training (SageMaker / analysts) ----------
    const trainingRole = new iam.Role(this, 'TrainingRole', {
      roleName: 'drivermemory-training',
      assumedBy: new iam.CompositePrincipal(
        new iam.ServicePrincipal('sagemaker.amazonaws.com'),
        new iam.AccountRootPrincipal(),
      ),
      description: 'Read prepared training data and write model artifacts',
    });
    this.bucket.grantRead(trainingRole, 'prepared/*');
    this.bucket.grantReadWrite(trainingRole, 'models/*');
    this.key.grantEncryptDecrypt(trainingRole);

    new cdk.CfnOutput(this, 'DataLakeBucketName', { value: this.bucket.bucketName });
    new cdk.CfnOutput(this, 'AthenaWorkgroup', { value: 'drivermemory' });
    new cdk.CfnOutput(this, 'TrainingRoleArn', { value: trainingRole.roleArn });
  }
}
