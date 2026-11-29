output "vpc_id" {
  value = module.network.vpc_id
}

output "public_subnet_ids" {
  value = module.network.public_subnet_ids
}

output "private_subnet_ids" {
  value = module.network.private_subnet_ids
}

output "devbox_instance_id" {
  value = module.devbox.instance_id
}

output "devbox_public_ip" {
  value = module.devbox.public_ip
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
