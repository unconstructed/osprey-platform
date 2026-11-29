variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "vpc_cidr" {
  description = "Address range allowed to connect on port 6379."
  type        = string
}

variable "private_subnet_ids" {
  type = list(string)
}

variable "node_type" {
  type    = string
  default = "cache.t4g.micro"
}

variable "node_count" {
  description = "1 in dev. Prod: 2 for a standby with automatic failover."
  type        = number
  default     = 1
}

variable "snapshot_days" {
  description = "Days of daily snapshots. 0 = none (dev)."
  type        = number
  default     = 0
}
