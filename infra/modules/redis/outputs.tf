output "endpoint" {
  description = "Connect with TLS: rediss://<endpoint>:6379"
  value       = aws_elasticache_replication_group.this.primary_endpoint_address
}

output "security_group_id" {
  value = aws_security_group.redis.id
}
