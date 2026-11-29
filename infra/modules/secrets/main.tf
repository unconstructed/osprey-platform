# One customer-managed KMS key for app secrets, and two empty secrets.
# Terraform creates only the containers; the owner fills in the values in the
# AWS console, so no secret value is ever in code or state.
#
# - <name>/app: shared app secrets (Privy app secret, RPC URL, 0x API key).
# - <name>/trading-auth-key: the auto-trading authorization key. Kept separate
#   so that only the trade router's role can be granted it (technical.md).

resource "aws_kms_key" "app" {
  description             = "${var.name} app secrets"
  enable_key_rotation     = true
  deletion_window_in_days = 7
}

resource "aws_kms_alias" "app" {
  name          = "alias/${var.name}-app"
  target_key_id = aws_kms_key.app.key_id
}

resource "aws_secretsmanager_secret" "app" {
  name                    = "${var.name}/app"
  description             = "Fill in: PRIVY_APP_SECRET, RPC_URL, ZEROX_API_KEY (JSON)"
  kms_key_id              = aws_kms_key.app.arn
  recovery_window_in_days = 7
}

resource "aws_secretsmanager_secret" "trading_auth_key" {
  name                    = "${var.name}/trading-auth-key"
  description             = "Fill in: Privy authorization private key for auto-trading. Trade router only."
  kms_key_id              = aws_kms_key.app.arn
  recovery_window_in_days = 7
}
