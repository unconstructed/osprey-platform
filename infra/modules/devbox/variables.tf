variable "name" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_id" {
  description = "A public subnet (the box reaches the internet without a NAT gateway)."
  type        = string
}

variable "instance_type" {
  description = "t4g.small: 2 vCPU, 2 GB memory, ARM. Next size up: t4g.medium (4 GB)."
  type        = string
  default     = "t4g.small"
}

variable "disk_gb" {
  type    = number
  default = 20
}
