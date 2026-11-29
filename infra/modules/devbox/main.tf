# One small server that runs the whole dev stack in Docker: Postgres and Valkey
# now, the API, trade router and engine later. It sits in a public subnet so it
# can reach the internet without a NAT gateway, but accepts no inbound traffic.
# You get in through AWS Systems Manager (Session Manager): no SSH keys, no open
# ports. Prod uses the managed modules/database and modules/redis instead.

locals {
  # Graviton (ARM) types have a "g" after the generation number: t4g, m7g, c7gn...
  arch = can(regex("^[a-z]+[0-9]+g", var.instance_type)) ? "arm64" : "amd64"
}

data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"] # Canonical

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd-gp3/ubuntu-noble-24.04-${local.arch}-server-*"]
  }
}

resource "aws_iam_role" "this" {
  name = "${var.name}-box"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

# Lets you open a shell on the box from the AWS console (Session Manager).
resource "aws_iam_role_policy_attachment" "ssm" {
  role       = aws_iam_role.this.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_instance_profile" "this" {
  name = "${var.name}-box"
  role = aws_iam_role.this.name
}

resource "aws_security_group" "this" {
  name        = "${var.name}-box"
  description = "Dev box: no inbound, all outbound"
  vpc_id      = var.vpc_id
}

resource "aws_vpc_security_group_egress_rule" "all" {
  security_group_id = aws_security_group.this.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "-1"
}

resource "aws_instance" "this" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  subnet_id              = var.subnet_id
  vpc_security_group_ids = [aws_security_group.this.id]
  iam_instance_profile   = aws_iam_instance_profile.this.name

  # Windows checkouts may add CR characters; the script needs LF line endings.
  user_data = replace(file("${path.module}/cloud-init.sh"), "\r\n", "\n")

  credit_specification {
    cpu_credits = "standard" # slow down at the CPU limit instead of billing extra
  }

  metadata_options {
    http_tokens = "required" # IMDSv2 only
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = var.disk_gb
    encrypted   = true
  }

  tags = { Name = var.name }

  # Don't rebuild the box (and wipe dev data) when Ubuntu publishes a new image
  # or the setup script changes. Rebuild on purpose with -replace (see README).
  lifecycle {
    ignore_changes = [ami, user_data]
  }
}

# Fixed public address: stays the same across stop and start, for DNS later.
resource "aws_eip" "this" {
  domain   = "vpc"
  instance = aws_instance.this.id

  tags = { Name = var.name }
}
