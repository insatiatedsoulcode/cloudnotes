# CloudNotes — Cloud Engineering POC

A full-stack notes app built to practice cloud engineering concepts progressively.

**Stack:** React (Vite) + FastAPI + PostgreSQL
**Auth:** JWT bearer tokens with per-user note ownership + `admin` role (RBAC)
**Load testing / observability:** k6 → Prometheus (remote-write) → Grafana

---

## Quick Start (Phase 0 — No Docker)

### 1. Start PostgreSQL
```bash
# macOS
brew install postgresql@16 && brew services start postgresql@16
createdb cloudnotes

# Or use Docker just for the DB:
docker run -d --name pg -e POSTGRES_DB=cloudnotes -e POSTGRES_USER=postgres \
  -e POSTGRES_PASSWORD=postgres -p 5432:5432 postgres:16-alpine
```

### 2. Run the Backend
```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt

export DATABASE_URL="postgresql://postgres:postgres@localhost:5432/cloudnotes"
uvicorn app.main:app --reload --port 8000
# API docs at http://localhost:8000/docs
```

### 3. Run the Frontend
```bash
cd frontend
npm install
npm run dev
# App at http://localhost:3000
```

---

## API & Authentication

All routes are mounted under `/api`. Notes endpoints require a JWT bearer token.

| Method | Endpoint | Auth | Notes |
|--------|----------|------|-------|
| POST | `/api/auth/register` | — | JSON `{email, password}` → creates a user |
| POST | `/api/auth/login` | — | **form-encoded** `username` (=email) + `password` → `{access_token}` |
| GET | `/api/notes/` | Bearer | list notes |
| POST | `/api/notes/` | Bearer | create note `{title, content}` |
| GET | `/api/notes/{id}` | Bearer | fetch one |
| PUT | `/api/notes/{id}` | Bearer | update (owner or `admin` only) |
| DELETE | `/api/notes/{id}` | Bearer | delete (owner or `admin` only) |

Note: login follows the OAuth2 password flow, so it takes **form fields**, not JSON.
The `username` field holds the email. Swagger UI (`/docs`) handles this automatically.

```bash
# Register, then login to grab a token
curl -X POST http://localhost:8000/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"me@example.com","password":"secret123"}'

TOKEN=$(curl -s -X POST http://localhost:8000/api/auth/login \
  -d 'username=me@example.com&password=secret123' | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])')

# Use the token
curl http://localhost:8000/api/notes/ -H "Authorization: Bearer $TOKEN"
```

---

## Phase 1 — Docker (Full Stack)

```bash
# From project root:
docker compose up --build

# App at http://localhost
# API at http://localhost:8000/docs
# Postgres exposed at localhost:5432
# Prometheus at http://localhost:9090
# Grafana at http://localhost:3002  (admin / admin)

# Tear down (keeps DB data in the named volume):
docker compose down

# Tear down AND delete all data:
docker compose down -v
```

### Useful Docker Commands to Practice

```bash
# List running containers
docker ps

# Inspect logs of a service
docker compose logs -f backend

# Shell into a running container
docker exec -it cloudnotes_backend bash

# Inspect the Docker network
docker network inspect cloudnotes_default

# See image sizes (notice multi-stage build kept it lean)
docker images | grep cloudnotes

# Check what's in a named volume
docker volume inspect cloudnotes_postgres_data
```

---

## Load Testing — k6 + Prometheus + Grafana

The Docker stack ships with a monitoring pipeline so you can watch load-test
metrics live:

```
k6  ──remote-write──▶  Prometheus (:9090)  ──query──▶  Grafana (:3002)
```

### 1. Install k6
```bash
brew install k6            # macOS
```

### 2. Bring up the stack (includes Prometheus + Grafana)
```bash
docker compose up -d
```

### 3. Run the load test
The two env vars are what stream metrics into Prometheus as native histograms
(required for the p90/p95/p99 latency panels).

```bash
cd loadtest
K6_PROMETHEUS_RW_SERVER_URL=http://localhost:9090/api/v1/write \
K6_PROMETHEUS_RW_TREND_AS_NATIVE_HISTOGRAM=true \
k6 run -o experimental-prometheus-rw notes_load.js

# Override the load profile without editing the script:
#   k6 run --vus 50 --duration 2m ... notes_load.js
# Point at a different target:
#   k6 run -e BASE_URL=http://localhost ... notes_load.js
```

The test registers a fresh user, logs in (OAuth2 form flow), then loops
create-note + list-notes under load.

### 4. Watch the dashboard
Open **http://localhost:3002** (admin / admin) → **Dashboards → k6 → "k6 Load
Test — CloudNotes"**. Set the range to **Last 15 minutes**; panels refresh every
5s. Datasource + dashboard are auto-provisioned from `monitoring/grafana/`.

> Each run leaves test users/notes in Postgres. Wipe everything (DB + metrics)
> with `docker compose down -v`.

---

## Phase 2 — AWS EC2 (Manual Deploy)

### Prerequisites
- AWS account with IAM user (AdministratorAccess for learning)
- AWS CLI configured: `aws configure`
- Billing alert set at $20

### Step-by-step

#### 1. Create ECR Repositories
```bash
aws ecr create-repository --repository-name cloudnotes-backend --region ap-south-1
aws ecr create-repository --repository-name cloudnotes-frontend --region ap-south-1
```

#### 2. Push Images to ECR
```bash
ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
REGION=ap-south-1
ECR="$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com"

# Authenticate Docker to ECR
aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin $ECR

# Build and push
docker build -t $ECR/cloudnotes-backend:latest ./backend
docker push $ECR/cloudnotes-backend:latest

docker build --build-arg APP_ENV=production -t $ECR/cloudnotes-frontend:latest -f frontend/Dockerfile .
docker push $ECR/cloudnotes-frontend:latest
```

#### 3. Launch EC2 Instance
```bash
# Use the AWS Console or CLI:
aws ec2 run-instances \
  --image-id ami-0f58b397bc5c1f2e8 \   # Amazon Linux 2023 ap-south-1
  --instance-type t3.micro \
  --key-name your-key-pair \
  --security-group-ids sg-XXXX \
  --iam-instance-profile Name=EC2ECRReadRole \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=cloudnotes}]'
```

#### 4. Security Group Rules
Open these ports in the EC2 security group:
| Port | Protocol | Source | Purpose |
|------|----------|--------|---------|
| 22 | TCP | Your IP | SSH |
| 80 | TCP | 0.0.0.0/0 | HTTP (frontend) |
| 8000 | TCP | 0.0.0.0/0 | API (optional, for testing) |

#### 5. Install Docker on EC2 and Run
```bash
ssh -i your-key.pem ec2-user@<PUBLIC_IP>

# Install Docker
sudo yum update -y
sudo yum install -y docker
sudo systemctl start docker && sudo systemctl enable docker
sudo usermod -aG docker ec2-user

# Install compose plugin
sudo curl -L https://github.com/docker/compose/releases/latest/download/docker-compose-linux-x86_64 \
  -o /usr/local/bin/docker-compose
sudo chmod +x /usr/local/bin/docker-compose

# Authenticate to ECR (EC2 uses instance profile, no keys needed)
aws ecr get-login-password --region ap-south-1 | \
  docker login --username AWS --password-stdin $ECR

# Run the stack (create a compose file pointing to ECR images)
# Then:
docker compose up -d
```

---

## Phase 3 — AWS ECS (Fargate)

See the full ECS setup guide at https://ecsworkshop.com

Key resources to create (in order):
1. VPC with public/private subnets (or use default VPC to start)
2. ECR repos (already done above)
3. ECS Cluster (Fargate)
4. RDS PostgreSQL instance (move DB off containers)
5. AWS Secrets Manager secret for DB credentials
6. ECS Task Definitions (backend + frontend)
7. ECS Services
8. Application Load Balancer + target groups

---

## Phase 4 — CI/CD (GitHub Actions)

### Required GitHub Secrets
| Secret | Value |
|--------|-------|
| `AWS_ACCOUNT_ID` | Your 12-digit AWS account ID |
| `AWS_DEPLOY_ROLE_ARN` | ARN of IAM role GitHub can assume via OIDC |

### Set up OIDC trust (one-time)
```bash
# Create the OIDC provider in IAM (only needed once per AWS account)
aws iam create-open-id-connect-provider \
  --url https://token.actions.githubusercontent.com \
  --client-id-list sts.amazonaws.com \
  --thumbprint-list 6938fd4d98bab03faadb97b34396831e3780aea1

# Create an IAM role that GitHub Actions can assume
# Trust policy: allow token.actions.githubusercontent.com for your repo
# Permission policy: ECR push + ECS deploy
```

Once set, every `git push` to `main` triggers the full pipeline.

---

## Project Structure

```
cloudnotes/
├── backend/
│   ├── app/
│   │   ├── main.py            # FastAPI app, CORS, request logging, health check
│   │   ├── config.py          # pydantic-settings (env vars, JWT secret/expiry)
│   │   ├── database.py        # SQLAlchemy engine + session
│   │   ├── logger.py          # Central logging setup (layered, to stdout)
│   │   ├── dependencies.py    # get_current_user — JWT decode + user lookup
│   │   ├── models/            # ORM models: note.py, user.py
│   │   ├── schemas/           # Pydantic schemas: note.py, user.py (+ Token)
│   │   └── routers/
│   │       ├── auth.py        # register + login (JWT issue)
│   │       └── notes.py       # CRUD endpoints (ownership + admin RBAC)
│   ├── Dockerfile             # Multi-stage (python:3.12-slim), non-root user
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── App.jsx
│   │   ├── api/notes.js       # API client (no hardcoded hostnames)
│   │   └── components/
│   ├── Dockerfile             # Build → Nginx serve (built from repo root context)
│   └── vite.config.js         # Dev proxy to backend
├── nginx/
│   └── nginx.conf             # Reverse proxy: serves SPA + proxies /api + /health
├── monitoring/                # Load-test observability (auto-provisioned)
│   ├── prometheus.yml         # Prometheus config (remote-write receiver)
│   └── grafana/
│       ├── provisioning/      # Datasource + dashboard providers
│       └── dashboards/k6.json # "k6 Load Test — CloudNotes" dashboard
├── loadtest/
│   └── notes_load.js          # k6 script: register → login → create/list notes
├── docker-compose.yml         # Local dev orchestration (app + monitoring)
├── .dockerignore              # Keeps the repo-root build context lean
└── .github/workflows/
    └── deploy.yml             # CI/CD: test → build → push → ECS deploy
```
