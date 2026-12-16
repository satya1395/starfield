import { CfnOutput, Stack, type StackProps } from "aws-cdk-lib";
import { Certificate, CertificateValidation } from "aws-cdk-lib/aws-certificatemanager";
import type { IHostedZone } from "aws-cdk-lib/aws-route53";
import type { Construct } from "constructs";
import { type StageConfig, siteDomain } from "./config";

export interface CertStackProps extends StackProps {
  zone: IHostedZone;
}

/** CloudFront only accepts certificates from us-east-1, so the site certificate lives in its own stack. */
export class CertStack extends Stack {
  readonly certificate: Certificate;

  constructor(scope: Construct, id: string, cfg: StageConfig, props: CertStackProps) {
    super(scope, id, props);
    this.certificate = new Certificate(this, "Cert", {
      domainName: siteDomain(cfg),
      validation: CertificateValidation.fromDns(props.zone),
    });
    new CfnOutput(this, "SiteCertificateArn", { value: this.certificate.certificateArn });
  }
}
