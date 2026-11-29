output "kms_key_arn" {
  value = aws_kms_key.app.arn
}

output "app_secret_arn" {
  value = aws_secretsmanager_secret.app.arn
}

output "trading_auth_key_secret_arn" {
  value = aws_secretsmanager_secret.trading_auth_key.arn
}
