import { Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import {
  InstanceType,
  Peer,
  Port,
  type SubnetSelection,
  SubnetType,
  type Vpc,
} from "aws-cdk-lib/aws-ec2";
import { Key } from "aws-cdk-lib/aws-kms";
import {
  Credentials,
  DatabaseInstance,
  DatabaseInstanceEngine,
  PostgresEngineVersion,
  StorageType,
} from "aws-cdk-lib/aws-rds";
import { BlockPublicAccess, Bucket, BucketEncryption } from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";
import type { StageConfig } from "./config";

/**
 * Durable state: KMS key, artifact/log buckets and (for `rds` stages) a Postgres instance. Nothing here is replaced by an application deploy.
 */
export class DataStack extends Stack {
  readonly artifacts: Bucket;
  readonly logs: Bucket;
  readonly key: Key;
  readonly database?: DatabaseInstance;
  /** S3-managed encryption: ALB access logging cannot write to KMS-encrypted buckets. */
  readonly accessLogs: Bucket;

  constructor(
    scope: Construct,
    id: string,
    cfg: StageConfig,
    vpc: Vpc,
    appSubnets: SubnetSelection,
    props?: StackProps,
  ) {
    super(scope, id, props);
    const prod = cfg.production;
    this.key = new Key(this, "Key", { enableKeyRotation: true, alias: `starfield/${cfg.stage}` });

    const bucket = (name: string, expireDays: number) =>
      new Bucket(this, name, {
        encryption: BucketEncryption.KMS,
        encryptionKey: this.key,
        blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
        enforceSSL: true,
        versioned: prod,
        lifecycleRules: [{ expiration: Duration.days(expireDays) }],
        removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
        autoDeleteObjects: !prod,
      });
    this.artifacts = bucket("Artifacts", 365);
    this.logs = bucket("Logs", 90);
    this.accessLogs = new Bucket(this, "AccessLogs", {
      encryption: BucketEncryption.S3_MANAGED,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [{ expiration: Duration.days(prod ? 365 : 90) }],
      removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
      autoDeleteObjects: !prod,
    });

    if (cfg.database === "rds") {
      this.database = new DatabaseInstance(this, "Postgres", {
        engine: DatabaseInstanceEngine.postgres({ version: PostgresEngineVersion.VER_16 }),
        instanceType: new InstanceType(cfg.dbInstance),
        vpc,
        vpcSubnets: { subnetType: SubnetType.PRIVATE_ISOLATED },
        multiAz: cfg.dbMultiAz,
        databaseName: "starfield",
        credentials: Credentials.fromGeneratedSecret("starfield", {
          secretName: `starfield/${cfg.stage}/postgres`,
        }),
        storageType: StorageType.GP3,
        allocatedStorage: 20,
        maxAllocatedStorage: prod ? 500 : 100,
        storageEncryptionKey: this.key,
        backupRetention: Duration.days(prod ? 35 : 7),
        deletionProtection: prod,
        removalPolicy: prod ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
        cloudwatchLogsExports: ["postgresql"],
        enablePerformanceInsights: prod,
      });
      // Ingress from the app subnets (API tasks). Referencing the API security group here would
      // create a data → api → data cycle; runner tasks share the subnets but hold no credentials.
      for (const subnet of vpc.selectSubnets(appSubnets).subnets) {
        this.database.connections.allowFrom(
          Peer.ipv4(subnet.ipv4CidrBlock),
          Port.tcp(5432),
          `app subnet ${subnet.node.id}`,
        );
      }
    }
  }
}
