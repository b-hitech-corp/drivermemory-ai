import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import { Platform } from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecsPatterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';

export interface StageConfig {
  /** e.g. api.drivermemory.com. Required for HTTPS (the mobile app refuses plain HTTP). */
  apiDomain: string;
  /** Optional: Route 53 zone for automatic certificate validation and DNS record. */
  hostedZoneId?: string;
  hostedZoneName?: string;
  firebaseProjectId: string;
  alertEmail: string;
  monthlyBudgetUsd: number;
  dbInstanceClass: string;
  desiredCount: number;
  maxCount: number;
  rawRetentionDays: number;
  requireVerifiedEmail: boolean;
}

export interface ApiStackProps extends cdk.StackProps {
  stage: string;
  config: StageConfig;
  /** Shared data lake (prod). When omitted, the stage gets its own raw bucket. */
  dataLake?: { bucket: s3.IBucket; key: kms.IKey };
}

const REPO_ROOT = path.join(__dirname, '..', '..');
const CONTAINER_PORT = 8000;

export class ApiStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ApiStackProps) {
    super(scope, id, props);
    const { stage, config } = props;
    const isProd = stage === 'prod';
    const retain = cdk.RemovalPolicy.RETAIN;

    // ---------- Network: no NAT gateway (saves ~$33/month per AZ) ----------
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'data', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    vpc.addGatewayEndpoint('S3Endpoint', { service: ec2.GatewayVpcEndpointAwsService.S3 });

    // ---------- Encryption + secrets ----------
    const dataKey = new kms.Key(this, 'DataKey', {
      alias: `alias/drivermemory-${stage}`,
      enableKeyRotation: true,
      removalPolicy: retain,
    });

    // Losing these would break stored credential digests and driver pseudonyms: always retained.
    const appSecret = (name: string, description: string) =>
      new secretsmanager.Secret(this, name, {
        description,
        encryptionKey: dataKey,
        generateSecretString: { passwordLength: 64, excludePunctuation: true },
        removalPolicy: retain,
      });
    const apiKeyPepper = appSecret('ApiKeyPepper', 'HMAC pepper for tenant/driver credential digests');
    const sessionPepper = appSecret('SessionPepper', 'HMAC pepper for console session tokens');
    const vehicleHashSalt = appSecret('VehicleHashSalt', 'Salt for vehicle identifier hashing');
    const driverIdPepper = appSecret('DriverIdPepper', 'HMAC pepper mapping Firebase uids to pseudonymous driver IDs');
    // Written by `python -m drivermemory.ops issue-admin-key` (see docs/aws-deploy.md).
    const adminKeySecret = new secretsmanager.Secret(this, 'MobileTenantAdminKey', {
      description: 'Tenant-admin API key for the mobile-pilot tenant (tenant console / operator scripts)',
      encryptionKey: dataKey,
      removalPolicy: retain,
    });

    // ---------- Raw evidence bucket (the shared data lake in prod) ----------
    const rawBucket: s3.IBucket = props.dataLake?.bucket ?? new s3.Bucket(this, 'RawBucket', {
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: dataKey,
      bucketKeyEnabled: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      enforceSSL: true,
      versioned: false,
      removalPolicy: retain,
      lifecycleRules: [{
        expiration: cdk.Duration.days(config.rawRetentionDays),
        abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
      }],
    });

    // ---------- PostgreSQL ----------
    const db = new rds.DatabaseInstance(this, 'Database', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_16 }),
      instanceType: new ec2.InstanceType(config.dbInstanceClass),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      credentials: rds.Credentials.fromGeneratedSecret('drivermemory', {
        encryptionKey: dataKey,
        excludeCharacters: ' %+~`#$&*()|[]{}:;<>?!\'/@"\\,=^',
      }),
      databaseName: 'drivermemory',
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      storageEncryptionKey: dataKey,
      multiAz: false,
      publiclyAccessible: false,
      autoMinorVersionUpgrade: true,
      backupRetention: cdk.Duration.days(isProd ? 14 : 3),
      deletionProtection: isProd,
      removalPolicy: cdk.RemovalPolicy.SNAPSHOT,
      cloudwatchLogsExports: ['postgresql'],
      cloudwatchLogsRetention: logs.RetentionDays.ONE_MONTH,
    });
    const dbSecret = db.secret!;

    // ---------- TLS ----------
    let certificate: acm.ICertificate | undefined;
    let zone: route53.IHostedZone | undefined;
    if (config.apiDomain) {
      if (config.hostedZoneId && config.hostedZoneName) {
        zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
          hostedZoneId: config.hostedZoneId,
          zoneName: config.hostedZoneName,
        });
      }
      // Without a Route 53 zone, CloudFormation pauses until the validation CNAME
      // (shown in the ACM console) is added at the DNS provider.
      certificate = new acm.Certificate(this, 'ApiCertificate', {
        domainName: config.apiDomain,
        validation: zone ? acm.CertificateValidation.fromDns(zone) : acm.CertificateValidation.fromDns(),
      });
    }

    // ---------- API service: ECS Fargate behind an Application Load Balancer ----------
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc, containerInsightsV2: ecs.ContainerInsights.DISABLED });
    const logGroup = new logs.LogGroup(this, 'ApiLogs', {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const service = new ecsPatterns.ApplicationLoadBalancedFargateService(this, 'Api', {
      cluster,
      cpu: 512,
      memoryLimitMiB: 1024,
      desiredCount: config.desiredCount,
      runtimePlatform: { cpuArchitecture: ecs.CpuArchitecture.X86_64, operatingSystemFamily: ecs.OperatingSystemFamily.LINUX },
      publicLoadBalancer: true,
      assignPublicIp: true,
      taskSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      certificate,
      protocol: certificate ? elbv2.ApplicationProtocol.HTTPS : elbv2.ApplicationProtocol.HTTP,
      redirectHTTP: !!certificate,
      sslPolicy: certificate ? elbv2.SslPolicy.RECOMMENDED_TLS : undefined,
      domainName: zone ? config.apiDomain : undefined,
      domainZone: zone,
      circuitBreaker: { rollback: true },
      minHealthyPercent: 100,
      maxHealthyPercent: 200,
      healthCheckGracePeriod: cdk.Duration.seconds(120),
      enableExecuteCommand: false,
      taskImageOptions: {
        image: ecs.ContainerImage.fromAsset(REPO_ROOT, { file: 'Dockerfile', platform: Platform.LINUX_AMD64 }),
        containerPort: CONTAINER_PORT,
        logDriver: ecs.LogDrivers.awsLogs({ streamPrefix: 'api', logGroup }),
        command: [
          'sh', '-c',
          'python -m drivermemory.migrate && exec uvicorn drivermemory.saas_api:app --host 0.0.0.0 --port 8000 --workers 2 --proxy-headers --forwarded-allow-ips="*"',
        ],
        environment: {
          DRIVERMEMORY_REQUIRE_INGEST_CONSENT: 'true',
          DRIVERMEMORY_ENABLE_DEMO: 'false',
          DRIVERMEMORY_COOKIE_SECURE: 'true',
          DRIVERMEMORY_DB_NAME: 'drivermemory',
          DRIVERMEMORY_DB_SSLMODE: 'require',
          DRIVERMEMORY_RAW_BUCKET: rawBucket.bucketName,
          DRIVERMEMORY_FIREBASE_PROJECT_ID: config.firebaseProjectId,
          DRIVERMEMORY_FIREBASE_REQUIRE_VERIFIED_EMAIL: String(config.requireVerifiedEmail),
          DRIVERMEMORY_MOBILE_TENANT_SLUG: 'mobile-pilot',
          DRIVERMEMORY_STAGE: stage,
        },
        secrets: {
          DRIVERMEMORY_DB_HOST: ecs.Secret.fromSecretsManager(dbSecret, 'host'),
          DRIVERMEMORY_DB_PORT: ecs.Secret.fromSecretsManager(dbSecret, 'port'),
          DRIVERMEMORY_DB_USER: ecs.Secret.fromSecretsManager(dbSecret, 'username'),
          DRIVERMEMORY_DB_PASSWORD: ecs.Secret.fromSecretsManager(dbSecret, 'password'),
          DRIVERMEMORY_API_KEY_PEPPER: ecs.Secret.fromSecretsManager(apiKeyPepper),
          DRIVERMEMORY_SESSION_PEPPER: ecs.Secret.fromSecretsManager(sessionPepper),
          DRIVERMEMORY_VEHICLE_HASH_SALT: ecs.Secret.fromSecretsManager(vehicleHashSalt),
          DRIVERMEMORY_DRIVER_ID_PEPPER: ecs.Secret.fromSecretsManager(driverIdPepper),
        },
      },
    });

    service.targetGroup.configureHealthCheck({
      path: '/health',
      healthyHttpCodes: '200',
      interval: cdk.Duration.seconds(30),
      healthyThresholdCount: 2,
      unhealthyThresholdCount: 3,
    });
    service.targetGroup.setAttribute('deregistration_delay.timeout_seconds', '30');
    db.connections.allowDefaultPortFrom(service.service, 'DriverMemory API tasks');

    const taskRole = service.taskDefinition.taskRole;
    rawBucket.grantReadWrite(taskRole);
    rawBucket.grantDelete(taskRole);
    props.dataLake?.key.grantEncryptDecrypt(taskRole);
    taskRole.addToPrincipalPolicy(new iam.PolicyStatement({
      actions: ['s3:ListBucketVersions'],
      resources: [rawBucket.bucketArn],
    }));
    adminKeySecret.grantWrite(taskRole);

    const scaling = service.service.autoScaleTaskCount({ minCapacity: config.desiredCount, maxCapacity: Math.max(config.desiredCount, config.maxCount) });
    scaling.scaleOnCpuUtilization('Cpu', { targetUtilizationPercent: 65 });

    // ---------- WAF on the load balancer ----------
    const managed = (name: string, priority: number, overrides?: wafv2.CfnWebACL.RuleActionOverrideProperty[]): wafv2.CfnWebACL.RuleProperty => ({
      name,
      priority,
      overrideAction: { none: {} },
      statement: { managedRuleGroupStatement: { vendorName: 'AWS', name, ruleActionOverrides: overrides } },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: name, sampledRequestsEnabled: true },
    });
    const webAcl = new wafv2.CfnWebACL(this, 'WebAcl', {
      scope: 'REGIONAL',
      defaultAction: { allow: {} },
      visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: `drivermemory-${stage}`, sampledRequestsEnabled: true },
      rules: [
        {
          name: 'RateLimitPerIp',
          priority: 0,
          action: { block: {} },
          statement: { rateBasedStatement: { limit: 1000, aggregateKeyType: 'IP' } },
          visibilityConfig: { cloudWatchMetricsEnabled: true, metricName: 'RateLimitPerIp', sampledRequestsEnabled: true },
        },
        managed('AWSManagedRulesAmazonIpReputationList', 1),
        // Trip uploads exceed the rule set's 8 KB body limit; count instead of block.
        managed('AWSManagedRulesCommonRuleSet', 2, [{ name: 'SizeRestrictions_BODY', actionToUse: { count: {} } }]),
        managed('AWSManagedRulesKnownBadInputsRuleSet', 3),
      ],
    });
    new wafv2.CfnWebACLAssociation(this, 'WebAclAssociation', {
      resourceArn: service.loadBalancer.loadBalancerArn,
      webAclArn: webAcl.attrArn,
    });

    // ---------- Alarms + budget ----------
    const alerts = new sns.Topic(this, 'Alerts', { displayName: `DriverMemory ${stage} alerts` });
    if (config.alertEmail) alerts.addSubscription(new subscriptions.EmailSubscription(config.alertEmail));
    const alarm = (name: string, metric: cloudwatch.IMetric, threshold: number, op: cloudwatch.ComparisonOperator, periods = 1, missing = cloudwatch.TreatMissingData.NOT_BREACHING) => {
      const a = new cloudwatch.Alarm(this, name, {
        alarmName: `drivermemory-${stage}-${name}`,
        metric,
        threshold,
        comparisonOperator: op,
        evaluationPeriods: periods,
        treatMissingData: missing,
      });
      a.addAlarmAction(new cwActions.SnsAction(alerts));
      a.addOkAction(new cwActions.SnsAction(alerts));
      return a;
    };
    const fiveMin = { period: cdk.Duration.minutes(5) };
    const GT = cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD;
    const LT = cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD;
    alarm('Api5xx', service.targetGroup.metrics.httpCodeTarget(elbv2.HttpCodeTarget.TARGET_5XX_COUNT, { ...fiveMin, statistic: 'Sum' }), 10, GT);
    alarm('Alb5xx', service.loadBalancer.metrics.httpCodeElb(elbv2.HttpCodeElb.ELB_5XX_COUNT, { ...fiveMin, statistic: 'Sum' }), 10, GT);
    alarm('NoHealthyTasks', service.targetGroup.metrics.healthyHostCount({ period: cdk.Duration.minutes(1), statistic: 'Minimum' }), 1, LT, 3, cloudwatch.TreatMissingData.BREACHING);
    alarm('ApiCpuHigh', service.service.metricCpuUtilization(fiveMin), 85, GT, 3);
    alarm('DbCpuHigh', db.metricCPUUtilization(fiveMin), 80, GT, 3);
    alarm('DbStorageLow', db.metricFreeStorageSpace(fiveMin), 2 * 1024 ** 3, LT);

    if (config.alertEmail) {
      new budgets.CfnBudget(this, 'MonthlyBudget', {
        budget: {
          budgetName: `drivermemory-${stage}-monthly`,
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: config.monthlyBudgetUsd, unit: 'USD' },
        },
        notificationsWithSubscribers: [
          {
            notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 80, thresholdType: 'PERCENTAGE' },
            subscribers: [{ subscriptionType: 'EMAIL', address: config.alertEmail }],
          },
          {
            notification: { notificationType: 'FORECASTED', comparisonOperator: 'GREATER_THAN', threshold: 100, thresholdType: 'PERCENTAGE' },
            subscribers: [{ subscriptionType: 'EMAIL', address: config.alertEmail }],
          },
        ],
      });
    }

    // ---------- Outputs ----------
    new cdk.CfnOutput(this, 'ApiUrl', {
      value: config.apiDomain ? `https://${config.apiDomain}` : `http://${service.loadBalancer.loadBalancerDnsName}`,
      description: 'Set as EXPO_PUBLIC_DRIVERMEMORY_API_URL in the EAS environment',
    });
    new cdk.CfnOutput(this, 'LoadBalancerDns', {
      value: service.loadBalancer.loadBalancerDnsName,
      description: zone ? 'Alias record created in Route 53' : `Create CNAME ${config.apiDomain || '<api domain>'} -> this value at your DNS provider`,
    });
    new cdk.CfnOutput(this, 'RawBucketName', { value: rawBucket.bucketName });
    new cdk.CfnOutput(this, 'DatabaseEndpoint', { value: db.dbInstanceEndpointAddress });
    new cdk.CfnOutput(this, 'ClusterName', { value: cluster.clusterName });
    new cdk.CfnOutput(this, 'ServiceName', { value: service.service.serviceName });
    new cdk.CfnOutput(this, 'AlertsTopicArn', { value: alerts.topicArn });
    new cdk.CfnOutput(this, 'AdminKeySecretArn', { value: adminKeySecret.secretArn });
    new cdk.CfnOutput(this, 'TaskDefinitionArn', { value: service.taskDefinition.taskDefinitionArn });
    new cdk.CfnOutput(this, 'TaskSubnets', { value: vpc.publicSubnets.map(subnet => subnet.subnetId).join(',') });
    new cdk.CfnOutput(this, 'TaskSecurityGroup', { value: service.service.connections.securityGroups[0].securityGroupId });
  }
}
