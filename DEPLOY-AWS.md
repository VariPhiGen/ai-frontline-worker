# Deploy on AWS (Mumbai, ap-south-1)

About 20 minutes. Requirements: an AWS account, a domain name you can add a DNS record to, and your Claude API key (or another model provider's key).

## 1. Choose the server

| Use | Instance | vCPU / RAM | Approx. cost (on-demand, Mumbai) |
|---|---|---|---|
| Demo, one site (recommended) | **m7g.large** (ARM) | 2 / 8 GB | about $43/month |
| Several sites, many workers | m7g.xlarge | 4 / 16 GB | about $85/month |
| Local model on the server (no Claude) | g-series GPU instance | — | much more; usually better on-prem |

Disk: 50 GB gp3. OS: **Ubuntu 24.04 LTS** (arm64 for m7g). The model runs at Claude's end, so the server needs no GPU.

## 2. Launch it (EC2 console, region Asia Pacific (Mumbai))

1. Go to EC2 → Launch instance. Name it `afw`, pick Ubuntu 24.04 arm64 and m7g.large, choose or create a key pair, and set 50 GB of storage.
2. Security group, inbound rules:
   - 22 (SSH) from **your IP only**
   - 80 and 443 from anywhere (HTTPS, and the certificate check)
   - 8443 from your office IPs only (event log API for other software); skip it if you don't need it
3. Launch. Then go to **Elastic IPs → Allocate → Associate** it with the instance, so the address never changes.
4. At your DNS provider, add an **A record**: `afw.yourcompany.com` → the Elastic IP.

## 3. Install

```bash
ssh -i your-key.pem ubuntu@afw.yourcompany.com
git clone https://github.com/VariPhiGen/ai-frontline-worker.git && cd ai-frontline-worker
DOMAIN=afw.yourcompany.com EMAIL=you@yourcompany.com DEMO=1 bash scripts/aws-bootstrap.sh
```

`DEMO=1` also starts the sample enterprise. Leave it out when real modules are connected. For a private repo, use a GitHub deploy key or a fine-grained token to clone.

The script installs Docker, adds swap, creates `.env` with random keys, turns on HTTPS (Let's Encrypt), builds and starts everything, and schedules a nightly database backup. At the end it prints the admin username and password.

## 4. First sign-in

1. Open `https://afw.yourcompany.com` and sign in.
2. **Settings → Users:** change the admin password and add your team (operators or admins).
3. **Settings → Model:** choose Claude, paste your key, **Test**, then **Save**.
4. **Control panel → Simulate an alert** to see a full job run.

## 5. WhatsApp and Telegram (optional)

- **WhatsApp:** in your Meta app, go to WhatsApp → Configuration and set the callback URL to `https://afw.yourcompany.com/channels/whatsapp` with your verify token, then subscribe to `messages`. Enter the access token, phone number ID, app secret and verify token in **Settings → Integrations**. People must be allowed in the list there before workers will answer them.
- **Telegram:** create a bot with @BotFather, paste the token in **Settings → Integrations**, Save, then press **Connect Telegram**.

## Day to day

```bash
cd ~/ai-frontline-worker
git pull && bash scripts/setup.sh && docker compose up -d --build   # update (keeps your .env and data)
docker compose ps                                                  # status
docker compose logs -f brain                                       # worker engine logs
./scripts/backup.sh                                                # backup now (nightly is automatic)
```

## Security checklist

- SSH only from your IP. Ports 3000/8070/8080/8090 are bound to 127.0.0.1 on the server, so only Caddy (80/443/8443) is reachable from outside.
- Keep `.env` private. `SETTINGS_KEY` encrypts the API keys saved in Settings.
- Outside chat users (WhatsApp/Telegram) can only read and remember things. Anything that changes something waits for an admin.
- Turn on EBS snapshots (AWS Backup) as a second copy of `backups/`.
