# Pontis 🌌
**Bridge any AI coding agent CLI to any LLM provider — with zero config.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue)](https://github.com/khrees/pontis/blob/main/LICENSE)
[![Release](https://img.shields.io/github/v/release/khrees/pontis?include_prereleases&color=00f2fe)](https://github.com/khrees/pontis/releases)
[![Build Status](https://img.shields.io/github/actions/workflow/status/khrees/pontis/release.yml)](https://github.com/khrees/pontis/actions)

---

Coding harnesses like **Claude Code** and **OpenAI Codex CLI** are built around proprietary cloud models. **Pontis** breaks the lock-in.

Pontis is a universal gateway and runtime launcher that translates real-time agent protocols (Anthropic Messages, OpenAI Chat, and Responses API). Run **Claude Code**, **Codex**, **Hermes Agent**, **OpenCode**, or **Pi** against **Google**, **OpenCode**, **Cloudflare Workers AI**, or your **local Ollama / LM Studio models** without touching configuration files.

```
┌────────────────────────────────────────────────────────────────────────┐
│                  Coding Agent CLIs (Terminal Harnesses)                │
│       Claude Code · Codex CLI · Hermes Agent · OpenCode · Pi           │
└───────────────────────────────────┬────────────────────────────────────┘
                                    │
                         ┌──────────▼──────────┐
                         │   PONTIS GATEWAY    │  ◄── Real-time Protocol Translation
                         │  (Local Proxy/CLI)  │      · Tool Calling & Streaming
                         └──────────┬──────────┘      · Reasoning Tokens & Context
                                    │                 · Encrypted Credential Vault
┌───────────────────────────────────┴────────────────────────────────────┐
│                         LLM Backends & Providers                       │
│    Google Gemini · OpenCode Zen/Go · Cloudflare · Local                │
│           (Gemini 2.5, DeepSeek, Kimi, Qwen, Ollama, LM Studio)        │
└────────────────────────────────────────────────────────────────────────┘
```

---

## ⚡ 60-Second Quick Start

### 1. Install Pontis

#### Stable Release (Recommended)
```bash
curl -fsSL https://pontis.khrees.com/install | bash
```

#### Install with All Agent CLIs
To install Pontis alongside Claude Code, Codex, Hermes Agent, OpenCode, and Pi in one command:
```bash
curl -fsSL https://pontis.khrees.com/install | bash -s -- --with-clients
```

#### Install Nightly / Pre-release Channel
To try cutting-edge features and newly supported upstream models:
```bash
# Using installer flag
curl -fsSL https://pontis.khrees.com/install | bash -s -- --nightly

# Or via environment variable
curl -fsSL https://pontis.khrees.com/install | PONTIS_VERSION=nightly bash
```

### 2. Launch
```bash
pontis
```
* **First Launch**: Fast guided setup — pick a model from one flat list (free models first), pick your agent, and go. Zero-setup free-tier providers are inferred automatically; you only type a key if the provider needs one.
* **Subsequent Launches**: Instant **1-Click Quick Launch** (press Enter to run your last stack immediately), or skip even that prompt with `pontis up`.

---

## 🚀 Direct Agent Launchers

Launch your favorite assistant directly with your active configuration:

```bash
pontis claude       # Launch Claude Code via Pontis
pontis codex        # Launch OpenAI Codex CLI via Pontis
pontis hermes       # Launch Hermes Agent via Pontis
pontis opencode     # Launch OpenCode via Pontis
pontis pi           # Launch Pi via Pontis
pontis server       # Run proxy server only (http://localhost:8787)
pontis up           # Zero-prompt launch of the last used client/provider/model
```

### ⚡ Fast-Launch Modes (few or zero prompts)

```bash
# Resume exactly your last session — proxy + client launch with no prompts.
# Falls back to the setup wizard if nothing was ever launched.
pontis up

# One-prompt launcher equivalent: press Enter on "Launch last session?".
pontis

# Fully scripted launches — every setting from flags, no prompts at all
# (auto-installs the client if missing unless --no-install).
pontis claude -m glm-5.3-flash-free -p opencode
pontis codex -m gemini-3.8-flash -p google -k <AI Studio key>

# The setup wizard is model-first: one flattened list with [Free]/[Google]/
# [Local]/[Cloudflare] tags. Typical runs ask 1–3 prompts total:
#   1 prompt  — launch last session (returning users)
#   2 prompts — model + client (fresh default, free tier)
#   3 prompts — model + credentials + client (providers that need a key)
# Add --review to bring back the final launch-confirmation prompt.
pontis --review
```

> Saved credentials always connect silently — prompts only appear when a
> provider genuinely has no usable key yet. Change keys later with
> `pontis auth` / `pontis login`.

---

## 🧭 Compatibility Matrix

| Client Harness | Native Protocol | Supported Upstreams | Key Features Handled |
| :--- | :--- | :--- | :--- |
| **Claude Code** | Anthropic Messages (`/v1/messages`) | Google, OpenCode, Cloudflare, Local | Tool use translation, vision/image remapping, prompt cache markers |
| **Codex CLI** | OpenAI Responses API (`/v1/responses`) | Google, OpenCode, Cloudflare, Local | Turn caching (`previous_response_id`), model metadata generation, event streaming |
| **Hermes Agent** | OpenAI Chat Completions | Google, OpenCode, Cloudflare, Local | Autonomous agent execution, dynamic base URL and model injection |
| **OpenCode** | OpenAI / Custom | Google, OpenCode, Cloudflare, Local | Automatic `auth.json` management, dynamic model remapping |
| **Pi** | Custom Provider | Google, OpenCode, Cloudflare, Local | Auto-injected `models.json` profile, dynamic API key resolution |

---

## ⚙️ Configuration & Management

### Providers & Models
Pontis performs real-time discovery against your active engine (no hardcoded fallback lists):

```bash
# Discover live models for a provider
pontis models -p google         # Queries live Gemini & Gemma models
pontis models -p local          # Scans running Ollama / LM Studio models
pontis models -p opencode       # Queries active OpenCode models
pontis models -p cloudflare     # Queries Cloudflare Workers AI models

# Switch active provider or model
pontis config set provider google
pontis config set model gemini-2.5-flash

pontis config set provider local
pontis config set model qwen3.5:latest

pontis config set provider opencode
pontis config set model deepseek-v4-flash-free

# View current preferences
pontis config
```

### Secure Auth Vault (AES-256-GCM)
Keys are encrypted on disk in `~/.pontis/credentials.enc` — never stored in plaintext.
The vault uses AES-256-GCM with a random per-installation key (`~/.pontis/.secret`,
`0600`). This protects keys against casual inspection and plaintext-at-rest exposure
(e.g. in backups or a stolen disk image); note that, like most local CLIs, the key is
stored under your OS user, so it is not a defense against malware already running as
you. Stored writes are atomic, and a corrupt key is backed up (never silently
overwritten) so existing credentials aren't bricked without warning.

```bash
pontis auth list                # Check configured providers and key status
pontis auth set google          # Save free Google AI Studio API key
pontis auth set opencode        # Save OpenCode Service Account API key
pontis auth set cloudflare      # Save Cloudflare Account ID & API Token
pontis auth set local           # Set local endpoint (default: http://localhost:11434/v1)
pontis auth clear               # Wipe all stored credentials
```

### 🔑 OpenCode Authentication & Setup (Service Accounts)

OpenCode manages API keys through Service Accounts on the **[OpenCode Console](https://opencode.ai/console)**:

1. Log in to [opencode.ai/console](https://opencode.ai/console).
2. Go to **Service Accounts** $\rightarrow$ Create a Service Account (name it **`pontis`**).
3. Create and copy an API Key for the `pontis` service account.
4. Save it into Pontis:
   ```bash
   pontis auth set opencode
   # or export OPENCODE_API_KEY="sk-..."
   ```

> [!IMPORTANT]
> **OpenCode Free Tier vs. Paid Models & `FreeTierError`:**
> * **Free Models**: `nemotron-3-super-free`, `nemotron-3.5-lightning-free`, `ling-3.0-flash-fin-free`, `muse-spark-1.3-contributor-free`, `big-pickle`, `mimo-v2.5-free`.
> * **Paid Models (Require console credits)**: `claude-sonnet-4-6`, `claude-3-5-haiku`, `gpt-5.4-mini`, `gpt-5.3-codex`, `kimi-k2.6`, `glm-5.1`, `minimax-m2.7`, `grok-build-0.1`, `qwen3.6-plus`. **Note that Kimi, GLM, Grok, and MiniMax are paid models, not free.**
> * **`FreeTierError` Warning**: Calling free models via an external Service Account key can trigger:  
>   `{"type":"error","error":{"type":"FreeTierError","message":"OpenCode's free tier can only be used from within OpenCode"}}`  
>   OpenCode restricts free models from external automated API clients. To use OpenCode via Pontis with an SA token, add credits in [opencode.ai/console](https://opencode.ai/console) to access paid models. For **100% free external agent usage without credits**, switch to **Google AI Studio** (`pontis auth set google`) or **Local Ollama** (`pontis config set provider local`).

### Manage Agent CLIs
```bash
pontis clients                  # View installed agent CLIs and versions
pontis install claude           # Install missing client CLI
pontis install hermes
pontis install codex
```

---

## ⚠️ Important: Model Switching Inside Sessions

When an agent is launched through Pontis, the session is tied to your configured Pontis provider and model.

> [!WARNING]
> **Do not switch to native model names (`claude-3-7-sonnet`, `gpt-5.3-codex`) inside the client CLI's in-session `/model` switcher.**
>
> * **Why?** Upstreams like Ollama or OpenCode do not host proprietary OpenAI/Anthropic model weights. Pontis translates generic client requests to your active Pontis model, or the upstream will return `404 Not Found`.
> * **Want to use your native Claude Pro or OpenAI Plus subscription?** Launch `claude` or `codex` directly without Pontis.
> * **Want to change models in Pontis?** Switch before launching using `pontis config set model <model>` or through the interactive launcher.

> [!NOTE]
> **Claude Pro, Claude Max, and OpenAI/Codex paid plans are not used when running through Pontis.** Pontis replaces the client's account credentials with your configured provider key (OpenCode, Google AI Studio, etc.) and redirects all API traffic through the local proxy — your subscription is completely bypassed. This is by design: the whole point is to use the client's UI with a cheaper or free upstream.

---

## 🔧 Environment Variables (Optional Automation)

Bypass interactive menus by setting environment variables in CI/CD or automation scripts:

| Variable | Description | Default |
| :--- | :--- | :--- |
| `PONTIS_PROVIDER` | Provider preset (`opencode`, `cloudflare`, `google`, `local`) | `opencode` |
| `PONTIS_MODEL` | Active model identifier | Provider dynamic default |
| `PONTIS_DEFAULT_MODEL` | Global default fallback model across providers | Dynamic catalog pick |
| `PONTIS_DEFAULT_MODEL_<PROVIDER>` | Provider-specific default override (e.g. `PONTIS_DEFAULT_MODEL_GOOGLE`) | — |
| `PONTIS_VISION_MODEL` | Vision model fallback for image-bearing requests | Provider vision default |
| `PONTIS_UPSTREAM_URL` | Custom upstream base URL | Provider default |
| `PONTIS_UPSTREAM_FORMAT` | Upstream format (`openai`, `anthropic`, `openai-completions`) | `openai` |
| `OPENCODE_API_KEY` | OpenCode API token | — |
| `LOCAL_API_KEY` | Local engine API key (if required) | Dummy key |
| `PONTIS_DEBUG` | Enable verbose translation logging | `false` |
| `PONTIS_TIMEOUT_MS` | Upstream request timeout (ms) | `120000` (2 min) |

---

## 🛠️ Deployment as Cloudflare Worker (Optional)

Deploy Pontis as a centralized remote proxy on Cloudflare Workers:

```bash
npm install
npm run deploy
```

Configure your local CLI clients to use your remote endpoint:
```bash
export ANTHROPIC_BASE_URL="https://pontis-proxy.<your-subdomain>.workers.dev/zen"
export ANTHROPIC_API_KEY="your-opencode-api-key"
claude
```

---

## 🔍 Comprehensive Troubleshooting Guide

<details>
<summary><b>1. 429 Too Many Requests / Exceeded Rate Limits</b></summary>

* **Cause**: OpenCode free-tier models (like `mimo-v2.5-free`) have rate limits per minute (RPM). Fast sub-queries from agents like Codex or Claude can exhaust this quickly.
* **Remedies**:
  1. Switch to a faster OpenCode model with separate rate limit buckets:
     ```bash
     pontis config set model deepseek-v4-flash-free
     # or
     pontis config set model nemotron-3.5-lightning-free
     ```
  2. Switch to **Local Ollama** (zero rate limits, zero queues):
     ```bash
     pontis config set provider local
     pontis config set model qwen3.5:latest
     ```
  3. Switch to **Cloudflare Workers AI** for dedicated enterprise quotas.
</details>

<details>
<summary><b>2. 404 Not Found: Model Not Found</b></summary>

* **Cause**: The active model name is not pulled on your local engine or is misspelled.
* **Remedies**:
  1. Check what models are currently loaded in your local engine:
     ```bash
     pontis models -p local
     ```
  2. If using Ollama, pull the desired model:
     ```bash
     ollama pull qwen3.5:latest
     pontis config set model qwen3.5:latest
     ```
</details>

<details>
<summary><b>3. 401 / 403 Authentication Failed</b></summary>

* **Cause**: Invalid or expired API key / token.
* **Remedies**:
  1. Re-configure your API key:
     ```bash
     pontis auth set opencode
     # or
     pontis auth set cloudflare
     ```
  2. Verify that your OpenCode Service Account key is active at [opencode.ai/console](https://opencode.ai/console) $\rightarrow$ Service Accounts $\rightarrow$ `pontis`.
</details>

<details>
<summary><b>4. FreeTierError: OpenCode's free tier can only be used from within OpenCode</b></summary>

* **Cause**: OpenCode blocks free models (`big-pickle`, `nemotron`, `ling`, `muse-spark`, `mimo`) from external automated API clients or Service Account tokens.
* **Remedies**:
  1. Add credits to your OpenCode account at [opencode.ai/console](https://opencode.ai/console) and switch to a paid model:
     ```bash
     pontis config set model gpt-5.4-mini
     # or
     pontis config set model claude-sonnet-4-6
     ```
  2. Switch to **Google AI Studio** for 100% free external agent usage:
     ```bash
     pontis auth set google
     pontis config set provider google
     pontis config set model gemini-3.6-flash
     ```
  3. Switch to **Local Ollama**:
     ```bash
     pontis config set provider local
     ```
</details>

<details>
<summary><b>5. Port 8787 Already in Use</b></summary>

* **Cause**: An earlier proxy instance was left running in the background.
* **Remedy**: Kill the orphaned process on port 8787:
  ```bash
  lsof -ti :8787 | xargs kill -9
  ```
</details>

<details>
<summary><b>5. 502 Bad Gateway / Upstream Unreachable</b></summary>

* **Cause**: The upstream engine is not running, blocked by firewall, or DNS failed.
* **Remedies**:
  1. Test Ollama connectivity:
     ```bash
     curl http://localhost:11434/v1/models
     ```
  2. Test OpenCode connectivity:
     ```bash
     curl https://opencode.ai/zen/v1/models -H "Authorization: Bearer $OPENCODE_API_KEY"
     ```
  3. Ensure your local engine (Ollama, LM Studio, or vLLM) is started.
</details>

<details>
<summary><b>6. Request Tracing & Detailed Debug Logs</b></summary>

* Every response includes an `X-Request-Id` header (e.g. `req_abc123_4f`).
* Enable live translation inspection to view how prompts, tools, and responses are bridged:
  ```bash
  export PONTIS_DEBUG=true
  pontis claude
  ```
</details>

<details>
<summary><b>7. Request Timeout ("Upstream did not respond in time")</b></summary>

* **Cause**: Heavy local models (e.g. 70B parameters) taking time to cold-start or evaluate long prompt contexts.
* **Remedy**: Increase the upstream timeout (default 120 seconds):
  ```bash
  export PONTIS_TIMEOUT_MS=300000 # 5 minutes
  ```
</details>

---

## 📜 License & Attribution

Licensed under the [MIT License](LICENSE).

Special thanks and credit to [@cucoleadan](https://github.com/cucoleadan) for the foundational protocol translation work in [opencode-cowork-proxy](https://github.com/cucoleadan/opencode-cowork-proxy).
