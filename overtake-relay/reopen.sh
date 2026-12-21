#!/bin/sh
# Reopens the relay after the kill switch closed it.  Usage: AWS_PROFILE=<profile> ./reopen.sh [rate] [burst]
set -eu
REGION="${AWS_REGION:-us-east-1}"; RATE="${1:-300}"; BURST="${2:-500}"
out() { aws cloudformation describe-stack-resource --region "$REGION" --stack-name overtake-relay --logical-resource-id "$1" --query StackResourceDetail.PhysicalResourceId --output text; }
API=$(out Api); TABLE=$(out Table)
aws apigatewayv2 update-stage --region "$REGION" --api-id "$API" --stage-name prod \
  --default-route-settings "ThrottlingRateLimit=$RATE,ThrottlingBurstLimit=$BURST" >/dev/null
aws dynamodb delete-item --region "$REGION" --table-name "$TABLE" --key '{"pk":{"S":"S"},"sk":{"S":"closed"}}'
aws dynamodb put-item --region "$REGION" --table-name "$TABLE" --item '{"pk":{"S":"S"},"sk":{"S":"total"},"n":{"N":"0"}}'
echo "Relay reopened (throttle $RATE/s, burst $BURST). It may take up to 10 seconds for warm Lambdas to notice."
