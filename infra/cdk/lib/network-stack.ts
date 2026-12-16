import { RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import {
  FlowLogDestination,
  FlowLogTrafficType,
  GatewayVpcEndpointAwsService,
  InterfaceVpcEndpointAwsService,
  IpAddresses,
  type SubnetSelection,
  SubnetType,
  Vpc,
} from "aws-cdk-lib/aws-ec2";
import { LogGroup, RetentionDays } from "aws-cdk-lib/aws-logs";
import type { Construct } from "constructs";
import type { StageConfig } from "./config";

/**
 * The VPC address range, also the "still reachable from inside the VPC" rule on the ALB
 * (api-stack.ts). A constant rather than `vpc.vpcCidrBlock` so the api stack needs no new
 * cross-stack export from a network stack that the release workflow never redeploys.
 */
export const VPC_CIDR = "10.40.0.0/16";

export class NetworkStack extends Stack {
  readonly vpc: Vpc;
  /** Where API and runner tasks run: private (NAT) subnets, or public subnets for NAT-less stages. */
  readonly appSubnets: SubnetSelection;

  constructor(scope: Construct, id: string, cfg: StageConfig, props?: StackProps) {
    super(scope, id, props);
    const appType = cfg.natGateway ? SubnetType.PRIVATE_WITH_EGRESS : SubnetType.PUBLIC;
    this.vpc = new Vpc(this, "Vpc", {
      ipAddresses: IpAddresses.cidr(VPC_CIDR),
      maxAzs: 2,
      natGateways: cfg.natGateway ? (cfg.production ? 2 : 1) : 0,
      subnetConfiguration: [
        { name: "public", subnetType: SubnetType.PUBLIC, cidrMask: cfg.natGateway ? 24 : 22 },
        ...(cfg.natGateway
          ? [{ name: "app", subnetType: SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 22 }]
          : []),
        { name: "data", subnetType: SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
    });
    this.appSubnets = { subnetType: appType };
    this.vpc.addFlowLog("FlowLog", {
      destination: FlowLogDestination.toCloudWatchLogs(
        new LogGroup(this, "FlowLogs", {
          logGroupName: `/starfield/${cfg.stage}/vpc-flow`,
          retention: RetentionDays.ONE_MONTH,
          removalPolicy: cfg.production ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
        }),
      ),
      trafficType: FlowLogTrafficType.REJECT,
    });
    // The S3 gateway endpoint is free; interface endpoints only matter without a public route.
    this.vpc.addGatewayEndpoint("S3", { service: GatewayVpcEndpointAwsService.S3 });
    if (cfg.natGateway) {
      this.vpc.addInterfaceEndpoint("SecretsManager", {
        service: InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      });
      // Fargate image pulls need both ECR endpoints when tasks have no public IP.
      this.vpc.addInterfaceEndpoint("Ecr", { service: InterfaceVpcEndpointAwsService.ECR });
      this.vpc.addInterfaceEndpoint("EcrDocker", {
        service: InterfaceVpcEndpointAwsService.ECR_DOCKER,
      });
      this.vpc.addInterfaceEndpoint("Logs", {
        service: InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
      });
    }
  }
}
