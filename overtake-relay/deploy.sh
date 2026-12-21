#!/bin/sh
# Deploys or updates the OverTake relay.  Usage:
#   AWS_PROFILE=<profile for the relay account> ./deploy.sh you@example.com
# Optional: ORIGINS="https://labface.github.io,http://localhost:*" for testing from a local copy of the game.
set -eu
cd "$(dirname "$0")"
EMAIL="${1:?give the alert email address}"
ORIGINS="${ORIGINS:-https://labface.github.io}"
REGION="${AWS_REGION:-us-east-1}"
STACK=overtake-relay

aws cloudformation deploy --region "$REGION" --stack-name "$STACK" --template-file template.yaml \
  --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
  --parameter-overrides "AlertEmail=$EMAIL" "AllowedOrigins=$ORIGINS"

ZIP="$(mktemp -d)/relay.zip"
zip -qr "$ZIP" src
for F in overtake-relay overtake-relay-kill; do
  aws lambda update-function-code --region "$REGION" --function-name "$F" --zip-file "fileb://$ZIP" >/dev/null
  aws lambda wait function-updated --region "$REGION" --function-name "$F"
done

URL=$(aws cloudformation describe-stacks --region "$REGION" --stack-name "$STACK" \
  --query "Stacks[0].Outputs[?OutputKey=='RelayUrl'].OutputValue" --output text)
echo "Relay is up: $URL"
echo "Check your email for an AWS notification subscription and confirm it, or alerts will not arrive."
