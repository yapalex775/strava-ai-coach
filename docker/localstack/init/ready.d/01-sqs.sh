#!/bin/bash
# Runs inside LocalStack once it is ready. Creates the webhook queue and its
# dead-letter queue (DLQ), matching what Terraform will create in Phase 4.
set -euo pipefail

DLQ_URL=$(awslocal sqs create-queue --queue-name webhook-events-dlq --query QueueUrl --output text)
DLQ_ARN=$(awslocal sqs get-queue-attributes --queue-url "$DLQ_URL" \
  --attribute-names QueueArn --query Attributes.QueueArn --output text)

# After 5 failed receives a message moves to the DLQ instead of retrying forever.
# Visibility timeout (180s) is 6x the planned worker timeout (30s), the AWS
# recommendation for Lambda event source mappings.
awslocal sqs create-queue --queue-name webhook-events --attributes "{
  \"VisibilityTimeout\": \"180\",
  \"RedrivePolicy\": \"{\\\"deadLetterTargetArn\\\":\\\"${DLQ_ARN}\\\",\\\"maxReceiveCount\\\":\\\"5\\\"}\"
}"

echo "SQS queues ready: webhook-events, webhook-events-dlq"
