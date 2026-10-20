import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

export interface GithubOidcStackProps extends cdk.StackProps {
  githubRepo: string; // owner/repo
  /** false when the account already has the GitHub OIDC provider. */
  createProvider: boolean;
}

/**
 * Deploy role for GitHub Actions. The role can only assume the CDK bootstrap
 * roles, so CloudFormation (not the workflow) holds the real permissions.
 */
export class GithubOidcStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: GithubOidcStackProps) {
    super(scope, id, props);
    const providerUrl = 'https://token.actions.githubusercontent.com';
    const provider = props.createProvider
      ? new iam.OpenIdConnectProvider(this, 'GithubProvider', { url: providerUrl, clientIds: ['sts.amazonaws.com'] })
      : iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(
          this,
          'GithubProvider',
          `arn:aws:iam::${this.account}:oidc-provider/token.actions.githubusercontent.com`,
        );

    const role = new iam.Role(this, 'DeployRole', {
      roleName: 'drivermemory-github-deploy',
      maxSessionDuration: cdk.Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
        StringLike: {
          'token.actions.githubusercontent.com:sub': [
            `repo:${props.githubRepo}:ref:refs/heads/master`,
            `repo:${props.githubRepo}:environment:aws-*`,
          ],
        },
      }),
    });
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['sts:AssumeRole', 'sts:TagSession'],
      resources: [`arn:aws:iam::${this.account}:role/cdk-hnb659fds-*-${this.account}-${this.region}`],
    }));
    // Lets the workflow run the one-off migration/ops tasks and read stack outputs.
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['cloudformation:DescribeStacks'],
      resources: [`arn:aws:cloudformation:${this.region}:${this.account}:stack/DriverMemory-*/*`],
    }));

    new cdk.CfnOutput(this, 'DeployRoleArn', { value: role.roleArn, description: 'Set as GitHub variable AWS_DEPLOY_ROLE_ARN' });
  }
}
