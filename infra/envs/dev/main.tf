module "network" {
  source = "../../modules/network"

  name       = "osprey-dev"
  cidr_block = "10.10.0.0/16"
}

# The whole dev stack (Postgres, Valkey, later the API, trade router and engine)
# runs on one small server to keep dev cheap. Prod uses the managed
# modules/database and modules/redis instead; see infra/PROD.md.
module "devbox" {
  source = "../../modules/devbox"

  name      = "osprey-dev"
  vpc_id    = module.network.vpc_id
  subnet_id = module.network.public_subnet_ids[0]
}

module "queues" {
  source = "../../modules/queues"

  name = "osprey-dev"
}

module "secrets" {
  source = "../../modules/secrets"

  name = "osprey-dev"
}
