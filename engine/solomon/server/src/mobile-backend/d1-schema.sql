-- Solomon Mobile Backend D1 Persistence Schema
-- Purpose: durable storage for governed objective packages, merchant records, evidence, and audit-linked decisions.
-- This migration is intentionally additive and does not replace the existing local desktop SQLite runtime.

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  subscription_status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL,
  password_hash TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE INDEX IF NOT EXISTS idx_users_tenant_email ON users(tenant_id, email);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);

CREATE TABLE IF NOT EXISTS merchant_profiles (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  merchant_name TEXT NOT NULL,
  business_type TEXT NOT NULL,
  monthly_revenue REAL,
  primary_workflow_need TEXT NOT NULL,
  decision_owner TEXT NOT NULL,
  success_metric TEXT NOT NULL,
  onboarding_status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE INDEX IF NOT EXISTS idx_merchant_profiles_tenant ON merchant_profiles(tenant_id);

CREATE TABLE IF NOT EXISTS crm_customers (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  merchant_id TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  status TEXT NOT NULL,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (merchant_id) REFERENCES merchant_profiles(id)
);

CREATE INDEX IF NOT EXISTS idx_crm_customers_tenant_merchant ON crm_customers(tenant_id, merchant_id);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  merchant_id TEXT,
  label TEXT NOT NULL,
  status TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE INDEX IF NOT EXISTS idx_workflows_tenant ON workflows(tenant_id);

CREATE TABLE IF NOT EXISTS objectives (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  merchant_id TEXT,
  objective_text TEXT NOT NULL,
  confirmed_goal TEXT NOT NULL,
  scope_boundary TEXT NOT NULL,
  budget_boundary TEXT NOT NULL,
  time_horizon TEXT NOT NULL,
  success_metric TEXT NOT NULL,
  authority_scope TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_objectives_tenant_created ON objectives(tenant_id, created_at);

CREATE TABLE IF NOT EXISTS plan_packages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  recommended_path TEXT NOT NULL,
  build_level TEXT NOT NULL,
  readiness_state TEXT NOT NULL,
  approval_status TEXT NOT NULL,
  no_action_path TEXT NOT NULL,
  zero_cost_path TEXT NOT NULL,
  low_cost_path TEXT NOT NULL,
  requested_action_path TEXT NOT NULL,
  selected_path_rationale TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (objective_id) REFERENCES objectives(id)
);

CREATE INDEX IF NOT EXISTS idx_plan_packages_tenant_objective ON plan_packages(tenant_id, objective_id);

CREATE TABLE IF NOT EXISTS plan_tasks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL,
  requires_approval INTEGER NOT NULL,
  connector_required TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (plan_id) REFERENCES plan_packages(id)
);

CREATE INDEX IF NOT EXISTS idx_plan_tasks_tenant_plan ON plan_tasks(tenant_id, plan_id);

CREATE TABLE IF NOT EXISTS generated_artifacts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  artifact_type TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  readiness_state TEXT NOT NULL,
  requires_review INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (plan_id) REFERENCES plan_packages(id)
);

CREATE INDEX IF NOT EXISTS idx_generated_artifacts_tenant_plan ON generated_artifacts(tenant_id, plan_id);

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  requested_action TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (plan_id) REFERENCES plan_packages(id)
);

CREATE INDEX IF NOT EXISTS idx_approval_requests_tenant_plan ON approval_requests(tenant_id, plan_id);

CREATE TABLE IF NOT EXISTS evidence_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  objective_id TEXT,
  decision_id TEXT,
  source_kind TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  claim TEXT NOT NULL,
  evidence_status TEXT NOT NULL,
  freshness TEXT NOT NULL,
  proof_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE INDEX IF NOT EXISTS idx_evidence_records_tenant_objective ON evidence_records(tenant_id, objective_id);

CREATE TABLE IF NOT EXISTS package_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  triggered_by TEXT NOT NULL,
  status TEXT NOT NULL,
  connector_used TEXT,
  external_action_taken INTEGER NOT NULL,
  audit_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (plan_id) REFERENCES plan_packages(id)
);

CREATE INDEX IF NOT EXISTS idx_package_runs_tenant_plan ON package_runs(tenant_id, plan_id);

CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  merchant_id TEXT,
  objective_id TEXT,
  plan_id TEXT,
  prompt TEXT NOT NULL,
  verdict TEXT NOT NULL,
  confidence TEXT NOT NULL,
  evidence_status TEXT NOT NULL,
  required_action TEXT NOT NULL,
  key_risk TEXT NOT NULL,
  change_mind_condition TEXT NOT NULL,
  next_executable_step TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE INDEX IF NOT EXISTS idx_decisions_tenant_created ON decisions(tenant_id, created_at);

CREATE TABLE IF NOT EXISTS context_files (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  merchant_id TEXT,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  storage_key TEXT NOT NULL,
  extraction_status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE INDEX IF NOT EXISTS idx_context_files_tenant ON context_files(tenant_id);

CREATE TABLE IF NOT EXISTS provider_states (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  family TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  preferred INTEGER NOT NULL,
  scopes TEXT NOT NULL,
  default_target TEXT,
  environment TEXT,
  quota_status TEXT,
  last_verified_at TEXT,
  health_message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE INDEX IF NOT EXISTS idx_provider_states_tenant_family ON provider_states(tenant_id, family, provider);

CREATE TABLE IF NOT EXISTS website_targets (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  update_method TEXT NOT NULL,
  auth_mode TEXT NOT NULL,
  credential_env_key TEXT,
  auth_header_name TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_website_targets_tenant_url ON website_targets(tenant_id, url);
