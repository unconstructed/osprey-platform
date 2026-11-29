output "vpc_id" {
  value = module.network.vpc_id
}

output "public_subnet_ids" {
  value = module.network.public_subnet_ids
}

output "private_subnet_ids" {
  value = module.network.private_subnet_ids
}

output "db_endpoint" {
  value = module.database.endpoint
}

output "db_secret_arn" {
  value = module.database.secret_arn
}

output "redis_endpoint" {
  value = module.redis.endpoint
}

output "trades_queue_url" {
  value = module.queues.trades_queue_url
}

output "app_secret_arn" {
  value = module.secrets.app_secret_arn
}

output "trading_auth_key_secret_arn" {
  value = module.secrets.trading_auth_key_secret_arn
}
