#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { ApiStack, StageConfig } from '../lib/api-stack';
import { GithubOidcStack } from '../lib/github-oidc-stack';

const app = new cdk.App();
const pinnedAccount: string | undefined = app.node.tryGetContext('account');
const credentialAccount = process.env.CDK_DEFAULT_ACCOUNT;
if (pinnedAccount && credentialAccount && pinnedAccount !== credentialAccount) {
  throw new Error(`AWS credentials are for account ${credentialAccount}, but DriverMemory deploys only to ${pinnedAccount}.`);
}
const account = pinnedAccount || credentialAccount;
const region = app.node.tryGetContext('region') || process.env.CDK_DEFAULT_REGION || 'us-east-1';
const env = { account, region };
const stages: Record<string, StageConfig> = app.node.tryGetContext('stages') || {};

// One-time: lets GitHub Actions deploy with short-lived OIDC credentials.
new GithubOidcStack(app, 'DriverMemory-GithubOidc', {
  env,
  githubRepo: app.node.tryGetContext('githubRepo'),
  createProvider: app.node.tryGetContext('createOidcProvider') !== 'false',
});

for (const [stage, config] of Object.entries(stages)) {
  new ApiStack(app, `DriverMemory-${stage}`, {
    env,
    stage,
    config: {
      ...config,
      // CI can override per-stage values without editing cdk.json.
      apiDomain: process.env[`DM_${stage.toUpperCase()}_API_DOMAIN`] || config.apiDomain,
      firebaseProjectId: process.env[`DM_${stage.toUpperCase()}_FIREBASE_PROJECT_ID`] || config.firebaseProjectId,
      alertEmail: process.env[`DM_${stage.toUpperCase()}_ALERT_EMAIL`] || config.alertEmail,
    },
  });
}

cdk.Tags.of(app).add('project', 'drivermemory');
