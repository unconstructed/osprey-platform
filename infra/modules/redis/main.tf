# One small Valkey node (Redis-compatible, about 20% cheaper than Redis OSS on
# ElastiCache) for the Nautilus cache and message bus. Private subnets only,
# encrypted at rest and in transit. Dev: single node, no snapshots.

resource "aws_elasticache_subnet_group" "this" {
  name       = var.name
  subnet_ids = var.private_subnet_ids
}

resource "aws_security_group" "redis" {
  name        = "${var.name}-redis"
  description = "Valkey access from inside the VPC"
  vpc_id      = var.vpc_id
}

# Dev: any address in the VPC. Narrow to the app security group in step 5.
resource "aws_vpc_security_group_ingress_rule" "redis" {
  security_group_id = aws_security_group.redis.id
  cidr_ipv4         = var.vpc_cidr
  ip_protocol       = "tcp"
  from_port         = 6379
  to_port           = 6379
}

resource "aws_elasticache_replication_group" "this" {
  replication_group_id = var.name
  description          = "Nautilus cache and message bus"

  engine             = "valkey"
  engine_version     = "8.0"
  node_type          = var.node_type
  num_cache_clusters = var.node_count # 1 in dev; 2+ with failover in prod
  port               = 6379

  automatic_failover_enabled = var.node_count > 1
  multi_az_enabled           = var.node_count > 1

  subnet_group_name  = aws_elasticache_subnet_group.this.name
  security_group_ids = [aws_security_group.redis.id]

  at_rest_encryption_enabled = true
  transit_encryption_enabled = true

  snapshot_retention_limit = var.snapshot_days
  apply_immediately        = true
}
