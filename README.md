# LabFactory

LabFactory is a Proxmox lab orchestration dashboard built around:
- reusable VM models
- drag-and-drop blueprints
- classroom-based deployments
- BullMQ job queues
- Terraform workers for deploy, start, stop, and destroy operations

The UI is served by the `dashboard` service, state is stored in PostgreSQL, and workflow execution is handled by Redis-backed workers.

Current version: `2.3.3`

## Runtime requirements

Starting an existing lab after a stop waits for each VM's QEMU Guest Agent through the Proxmox API, independently of guest IP addresses and credentials. The agent must be installed, enabled in Proxmox and running in every VM. If an agent does not respond within 20 minutes, the start fails and identifies the unready VMs. Initial deployments still check SSH/cloud-init or WinRM/Cloudbase-Init readiness.

Node.js 24 or newer is required. Docker images and CI use Node.js 24. The Kubernetes task backend loads a client dependency that is incompatible with Node.js 20; image builds verify that the client can be imported.

## Dashboard interaction updates

The dashboard provides searchable blueprints, VM models in the editor, labs and jobs, with module, classroom, OS, status and action filters. Views and individual blueprints/labs have bookmarkable hash URLs. Lab details open in a scrollable modal over the labs page and preserve expanded task output and VM selection during refresh.

Blueprint editing is separate from the library and protects unsaved changes when leaving or replacing a blueprint. Duplication creates an independent draft, including copies of uploaded files and the existing guest access settings. The editor keeps drag-and-drop creation; it does not add keyboard creation of VMs or customizations. Module records can be edited in place.

Destructive operations show contextual confirmations. **Clear finished job history** removes only completed/failed jobs and their resume checkpoints; **Cancel all jobs** separately cancels active and pending work while preserving finished history. The classroom conflict confirmation accepts `deploy` after a corrected entry and resolves cancellation on Escape, Cancel or dialog closure.

UI regression tests (Node 24+): `node --test tests/dashboardUx.test.js tests/dashboardUx.api.test.js tests/ansibleTasks.ui.test.js tests/vmBulkActions.test.cjs tests/fileStoragePanel.test.cjs`. DOM and mocked API tests do not replace browser or live infrastructure validation.

Blueprints can use one shared guest password or generate a different password for each workstation when a lab is deployed. Deployment details include a `Export VM CSV` action with the workstation, VM, IP, username, and password information for mail merge workflows.

## Authentication
The dashboard can be protected with OpenID Connect through Keycloak.

When `OIDC_ISSUER_URL` and `OIDC_CLIENT_ID` are configured:
- all dashboard pages and `/api/*` routes require authentication
- login is handled with the Authorization Code flow + PKCE
- the page footer shows the authenticated user

OIDC sessions are stored in the existing Redis instance (`REDIS_HOST`, `REDIS_PORT`,
`REDIS_PASSWORD`), with the prefix `labfactory:session:<OIDC_CLIENT_ID>:` and a TTL
matching the rolling cookie lifetime (`SESSION_MAX_AGE_MS`, default 8 hours).
Redis must be available for authenticated requests; there is no in-memory fallback.
The first deployment of Redis-backed sessions requires existing users to sign in again.

Kubernetes liveness and readiness probes use `/healthz`, a public process-health
endpoint registered before session and authentication middleware. It returns `200`
without creating a session or redirecting to the identity provider; it does not check
external dependencies. DEV and PROD build workflows install the
`deploy/kubernetes/dashboard-health` component alongside the updated image.

Required environment variables for OIDC:
- `SESSION_SECRET`
- `OIDC_ISSUER_URL`
- `OIDC_CLIENT_ID`

Optional environment variables:
- `OIDC_CLIENT_SECRET`
- `OIDC_SCOPES` (default: `openid profile email`)
- `OIDC_REDIRECT_URI`
- `SESSION_COOKIE_SECURE`
- `TRUST_PROXY`

### Authorization
Page and API access is controlled by two Keycloak **client roles** (not realm roles), created on the client identified by `OIDC_CLIENT_ID` and assigned per-user:
- `teacher` — access to the Labs pages (Dashboard, Blueprints, Labs, Modules)
- `admin` — access to everything, including Administration (Users, VM Models, Classrooms, Maintenance, Jobs)

Notes:
- Client roles are read from the access token's `resource_access.<clientId>.roles` claim. In Keycloak, the `roles` client scope must remain a **Default** (not Optional) scope on the client so this claim is included.
- A user authenticated via Keycloak but with neither role is shown a blocked "Access denied" screen, and all role-gated `/api/*` routes return `403`.
- The "Users" page shows each synchronized teacher's role as of their last blueprint/deployment activity — it does not live-sync with Keycloak, so a role change there only reflects after that user's next action.

## Stack
- `dashboard`: Express server + static UI
- `postgres`: persistent storage for models, blueprints, classrooms, and deployments
- `redis`: BullMQ backend
- `terraform-worker`: executes Terraform and Proxmox lifecycle actions
- `ansible-worker`: reserved for Ansible workflows

Current Docker services are defined in [docker-compose.yml](./docker-compose.yml).

## Main Features

### VM Models
VM models are stored in PostgreSQL and include:
- name
- description
- OS
  - `Windows 11`
  - `Windows Server`
  - `Ubuntu`
  - `Other`
- Proxmox template VMID
- clone mode
  - `full clone`
  - `linked clone`

The UI exposes OS selection with logos and uses the selected OS in the model cards and blueprint palette.

### Blueprints
Blueprints are created with drag and drop:
- drag VM models from the palette
- create one or more VM instances
- rename each instance
- save, reload, and delete blueprints

Each blueprint stores a reusable lab definition in PostgreSQL.
Each blueprint is also linked to the teacher who created it, using the authenticated OpenID Connect user email.
Each blueprint must also be attached to a module.

### Classrooms
Classrooms are used as deployment targets and include:
- name
- workstation count
- starting VLAN

For a classroom deployment:
- each workstation gets its own VLAN
- VLAN = `startingVlan + workstationIndex`

### Modules
Modules are managed from the `Administration` section.

Each module contains:
- a unique required number
- an optional description

### Lifecycle
Lifecycle works with prepared deployments:
1. choose a blueprint
2. choose a classroom
3. click `Prepare`
4. launch actions from the deployment row

Supported actions:
- deploy
- start
- stop
- destroy

Each prepared deployment is stored independently, so multiple labs can target the same classroom.
Each deployment also stores the teacher email that created it, using the authenticated OpenID Connect user email as the key.

For a classroom deployment, the blueprint is replicated for every workstation in the classroom.

VM naming convention:
- `<module-number>-<teacher-initials>-<blueprint-name>-<two-digit-workstation-number>-<instance-name>`

Example:
- `101-bh-soc-lab-01-dc`
- `101-bh-soc-lab-01-client`
- `101-bh-soc-lab-02-dc`

### Lifecycle State Refresh
The `Settings` page contains a `Refresh labs state` button.

This action queries Proxmox and reconciles deployment state with the real VM state:
- `running`
- `stopped`
- `destroyed`
- `mixed`

If a deployment is in a mixed state, the `Lifecycle` page shows:
- both `Start` and `Stop` icons
- a warning badge

### Jobs
The `Jobs` page provides:
- queue counters for Terraform and Ansible
- worker status
- one-line job history with:
  - queue
  - status
  - associated lab
  - action
  - duration
  - creation time
  - detail / error

The `Settings` page also contains a `Clear job history` button to remove completed and failed jobs from BullMQ history.

The danger zone also contains a `Clean orphaned disks` button. It uses the Proxmox API token to inspect QEMU VM configs, list volumes in `PROXMOX_ORPHANED_DISK_POOL` (`ceph-pool` by default), and remove pool volumes that are not referenced by any VM config. Volumes whose VMID still exists in Proxmox or whose RBD image still has watchers are ignored. The cleanup inventories the shared pool through one node at a time and stops at the first successful response, falling back to another node on failure. Failed attempts remain reported in the cleanup result. The request timeout defaults to five minutes (`PROXMOX_ORPHANED_DISK_CLEANUP_TIMEOUT_MS=300000`); an existing environment override takes precedence, and Proxmox may enforce a shorter server-side timeout. The cleanup uses direct Proxmox REST API calls; the `nodes/{node}/execute` endpoint is not used because Proxmox restricts it to `root@pam`.

## Terraform Behavior

Jobs for different labs can run concurrently: `TERRAFORM_JOB_CONCURRENCY` defaults to 4 and `ANSIBLE_JOB_CONCURRENCY` to 2 (accepted range: 1–8 per worker). A PostgreSQL advisory lock allows only **one Terraform deploy job globally**, including redeployments, through VM readiness checks. Start/stop and destroy jobs for other labs can proceed during that deployment. Subsequent Ansible customization can overlap with the next lab's Terraform deployment.

Terraform and Ansible share a lock per lab, preventing simultaneous operations on that lab across worker processes. Jobs waiting for a lock are delayed in BullMQ without consuming a worker slot or being reported as failed. Worker startup preserves active, waiting and delayed jobs; abandoned operations without a live job are marked failed. Stalled jobs are not replayed automatically.

Each Terraform job uses its own temporary configuration, variables, plan and `TF_DATA_DIR`, removed on completion or failure. The existing PostgreSQL backend and `blueprint-<deployment-id>` workspace names are unchanged, so existing lab state remains available. Workers must use the same PostgreSQL database for coordination and connect directly (session advisory locks are incompatible with transaction-mode connection pooling). Connection loss aborts the affected job. The provider mirror installed in the worker image remains read-only and shared.

Deploy both updated worker services together before using concurrent jobs; older workers do not acquire these locks. These limits control jobs, separately from Terraform's per-job VM parallelism and Ansible's per-job customization concurrency.
Terraform is used for deployment and destruction.

Before each Terraform apply (including retries), the worker checks the saved plan's VM creations against the Proxmox cluster inventory. Occupied VM, template and LXC IDs block the entire apply with a conflict message; duplicate or unknown planned IDs and inventory failures also block creation. A destroy-before-create replacement is allowed only when the Terraform state identifies that same VM on that node. This check does not reassign IDs or delete conflicting VMs. The Proxmox API token must have visibility of the full VM inventory. The check is not an atomic reservation against other applications creating VMs concurrently; Proxmox remains the final safeguard against collisions.

Important points:
- Proxmox authentication is done with API token environment variables
- LabFactory stores template VMIDs in the database
- before deploy, the Terraform worker resolves template VMID -> Proxmox VM name
- the Proxmox API token must have `VM.Audit` on each template VMID, for example `/vms/<template-vmid>`, so the worker can read the template name and disk layout
- each deployment uses its own Terraform workspace
- VMs are distributed round-robin across `PROXMOX_NODES`; when it is empty, the worker discovers online Proxmox nodes and falls back to `PROXMOX_NODE`
- VMs are registered in Proxmox HA only after guest readiness checks pass, using `vm_ha_state = "started"` by default; set `vm_ha_state` to an empty string to leave HA unmanaged
- Terraform and Telmate provider concurrency are controlled by `TERRAFORM_PARALLELISM` (`10` by default, capped at `64` by the worker)
- deployment state is tracked in PostgreSQL

`start` and `stop` do not run Terraform apply; they resolve each VM's current Proxmox node and call the Proxmox API directly on the deployed VMIDs. For HA-managed VMs, the worker requests the matching Proxmox HA state (`started` or `stopped`) instead of fighting the HA manager.

## Ubuntu Template Preparation
This procedure creates an Ubuntu Server **24.04 LTS** or **26.04 LTS** template. Both versions follow the same steps; step 6 applies to 26.04 only, because 26.04 builds its initramfs with Dracut while 24.04 uses initramfs-tools.

LabFactory clones the template, copies its Cloud-Init drive and supplies the user (`ciuser`, the blueprint's Linux username, `ubuntu` by default), the password (`cipassword`) and the network configuration (`ipconfig0`) through Proxmox Cloud-Init. Linux customization then runs over SSH.

A template that is not up to date makes every clone run `unattended-upgrades` on its first boot. It holds the dpkg lock, delays package installation (Docker CE) and slows the reboots of the customization: one slow VM delays the whole lab, because custom tasks start only once every VM has finished its preparation. Refresh the template regularly (see [Refreshing an existing template](#refreshing-an-existing-template)).

1. Create the VM in Proxmox from the `ubuntu-24.04.x-live-server-amd64.iso` or `ubuntu-26.04.x-live-server-amd64.iso` image:

| Tab | Setting |
|---|---|
| General | Free VMID (for example `9024` or `9026`), name such as `ubuntu-2404-template` |
| OS | Ubuntu ISO, type Linux 6.x - 2.6 Kernel |
| System | Machine `q35`, BIOS SeaBIOS (default), SCSI controller **VirtIO SCSI single**, **Qemu Agent** checked |
| Disks | `scsi0`, 20–32 GB, *Discard* checked (*SSD emulation* on SSD storage) |
| CPU | 2 cores, type `host` (or `x86-64-v2-AES` if the nodes have different CPUs) |
| Memory | 2048–4096 MB |
| Network | VirtIO, bridge of the lab network |

Then add **Hardware > Add > CloudInit Drive** (`ide2` or `scsi1`, on the same storage as the disk). LabFactory detects this drive in the template and recreates it on each clone.

2. Install Ubuntu Server:
- choose the standard **Ubuntu Server** installation (not minimized);
- keep DHCP for the network;
- storage: *Use an entire disk*, **uncheck “Set up this disk as an LVM group”** so Cloud-Init can grow the partition when a VM model uses a larger disk; do not enable disk encryption (26.04: no networking in the initramfs, see step 6);
- create a temporary user such as `template` (lab accounts are created by Cloud-Init);
- **check “Install OpenSSH server”**;
- select no additional snaps.

At the end, remove the ISO (**Hardware > CD/DVD Drive > Do not use any media**) and reboot.

3. Update the system and install Cloud-Init, the QEMU guest agent, and OpenSSH server:

```bash
sudo apt update
sudo apt full-upgrade -y
sudo apt install -y cloud-init qemu-guest-agent openssh-server
sudo systemctl enable qemu-guest-agent ssh
sudo reboot
```

After the reboot, the VM's IP address must appear in the Proxmox **Summary** (guest agent running).

4. Configure Cloud-Init for Proxmox and make sure the NoCloud datasource is allowed:

```bash
echo 'datasource_list: [ NoCloud, ConfigDrive ]' | sudo tee /etc/cloud/cloud.cfg.d/99-pve.cfg
```

5. Remove the network and Cloud-Init configuration left by the installer. Otherwise it takes precedence over the configuration supplied by Proxmox:

```bash
sudo rm -f /etc/cloud/cloud.cfg.d/90-installer-network.cfg \
           /etc/cloud/cloud.cfg.d/99-installer.cfg \
           /etc/cloud/cloud.cfg.d/subiquity-disable-cloudinit-networking.cfg
sudo rm -f /etc/netplan/50-cloud-init.yaml /etc/netplan/00-installer-config.yaml
```

6. **Ubuntu 26.04 only:** disable Dracut's early DHCP configuration. Skip this step on 24.04.

An observed failure occurs when `/run/systemd/network/zzzz-dracut-default.network` activates DHCP on `ens18` before Cloud-Init can rename it to `eth0`. Cloud-Init reports `Error renaming ... from ens18 to eth0` with `[busy]`, while the generated Netplan configuration contains the correct static IP. Running `sudo netplan apply` manually then applies the expected IP, but does not fix the template for future clones.

For VMs booting from a local virtual disk **without networking required in the initramfs** (no NFS/iSCSI root or network-based disk unlocking), disable Dracut's `dyn-netconf` module in the template:

```bash
sudo mkdir -p /etc/dracut.conf.d
echo 'omit_dracutmodules+=" dyn-netconf "' \
  | sudo tee /etc/dracut.conf.d/90-labfactory-no-dyn-netconf.conf

kernel_version="$(uname -r)"
sudo dracut --force "/boot/initrd.img-${kernel_version}" "$kernel_version"
echo "Dracut exit code: $?"
```

Proceed only if the build succeeds (exit code `0`, without build errors). Verify the resulting image:

```bash
sudo lsinitrd -m "/boot/initrd.img-$(uname -r)" | grep dyn-netconf || echo "OK: dyn-netconf absent"
```

Reboot into that kernel and check the network **without running `netplan apply`**:

```bash
sudo reboot
# After reconnecting:
uname -r
ip -4 address
ip -4 route
cloud-init status --long
sudo journalctl -b -u systemd-networkd --no-pager
```

The address and route should be applied automatically, without early DHCP activation through `zzzz-dracut-default.network` or the interface-renaming error. Keep the Dracut configuration file in the template: initramfs images built later by apt for new kernels also exclude the module.

**Old kernel remnants:** avoid `dracut --regenerate-all --force` for this procedure. It can attempt to build an image for a removed kernel whose directory remains under `/usr/lib/modules`, producing missing-module errors unrelated to `dyn-netconf`. In the observed case, `7.0.0-14-generic` was removed while `7.0.0-38-generic` and its modules were installed. Check `uname -r` and the installed kernel packages, and target the valid kernel explicitly as above; do not reboot after a failed build without checking the image for the kernel you intend to boot.

References: [Ubuntu 26.04 Dracut/Netplan conflict and dyn-netconf workaround](https://discourse.ubuntu.com/t/server-installation-creates-conflicting-dracut-and-netplan-networking-configuration/87238), [Dracut image generation](https://dracut-ng.github.io/dracut/man/dracut.8.html).

**Docker CE on 26.04:** the Docker CE customization configures the `download.docker.com` repository with the Ubuntu codename (`resolute` for 26.04). Before deploying Docker labs on 26.04, check that Docker publishes packages for it:

```bash
curl -s https://download.docker.com/linux/ubuntu/dists/ | grep -o 'resolute' | head -1
```

If nothing is returned, use 24.04 for Docker labs.

7. Optionally stop the apt timers from catching up immediately on the first boot of each clone. Their `Persistent=true` setting otherwise starts `apt-daily` and `apt-daily-upgrade` right after boot, because the template's last run is in the past:

```bash
for timer in apt-daily apt-daily-upgrade; do
  sudo mkdir -p "/etc/systemd/system/${timer}.timer.d"
  printf '[Timer]\nPersistent=false\n' \
    | sudo tee "/etc/systemd/system/${timer}.timer.d/labfactory.conf"
done
sudo systemctl daemon-reload
```

Security updates still run at the next scheduled time of the timers.

8. Check that no `apt` or `dpkg` process is still running (`pgrep -a 'apt|dpkg'` returns nothing), then clean the packages, the Cloud-Init state, the machine identifiers (to avoid duplicate identities and network conflicts on clones) and the SSH host keys (regenerated on first boot), and power off:

```bash
sudo apt autoremove --purge -y
sudo apt clean
sudo cloud-init clean --logs --seed
sudo truncate -s 0 /etc/machine-id
sudo rm -f /var/lib/dbus/machine-id
sudo rm -f /etc/ssh/ssh_host_*
history -c
sudo poweroff
```

The temporary `template` user can be kept to troubleshoot a failed first validation, and removed at the next refresh (`sudo deluser --remove-home template`).

9. Convert the VM into a Proxmox template (right-click > **Convert to template**). The Proxmox API token must have `VM.Audit` on the template VMID (for example `/vms/9024`) so the worker can read its name and disk layout. In LabFactory, create a VM model (OS `Ubuntu`, template VMID, clone mode) or update the template VMID of an existing model.

LabFactory expects Linux guest customization over SSH. The template must therefore expose an SSH server and allow login for the configured `linux_default_username`.

10. Validate the template with a **new clone** deployed by LabFactory: a small blueprint with one VM using a static IP and one without (DHCP), with Docker CE, an uploaded file and a simple Ansible task block. Before any manual `netplan apply`, verify that:
- the static VM receives its intended IP and gateway on its first boot;
- `cloud-init status --long` reports `done`, without interface-renaming errors;
- the two VMs have different hostnames and `machine-id`;
- SSH and the whole customization succeed quickly, without waiting for the dpkg lock.

A reboot of the template alone does not validate first-boot behavior on a new clone. LabFactory intentionally requests DHCP when no static IP is configured for the VM.

### Refreshing an existing template

Proxmox cannot boot a template directly. To update one:

1. Make a **full clone** of the template and start it.
2. Log in and update the system:

```bash
sudo apt update
sudo apt full-upgrade -y
sudo apt autoremove --purge -y
sudo reboot
```

3. After the reboot, check that `unattended-upgrades` has finished (`systemctl status unattended-upgrades`, no `apt`/`dpkg` process left). On 26.04, if a new kernel was installed, check that its initramfs still excludes `dyn-netconf` (`lsinitrd -m` command of step 6). Then repeat steps 7 and 8 above (apt timers if not already done, cleanup, power off).
4. Convert the clone into a template.
5. In LabFactory, update the **Proxmox template VMID** of the VM model, then validate it with a new deployment as in step 10.

Keep the old template until the new one has been validated; delete it afterwards. Deployed labs keep working: full clones do not depend on their template. Linked clones do, so destroy the labs that use linked clones of the old template before deleting it.

## Windows Template Preparation
The Windows template preparation flow is the same for Windows Server 2022 and Windows 11.

To prepare a Windows VM before converting it to a Proxmox template:

1. Install the QEMU guest agent.

2. Install Cloudbase-Init.
  # EDIT BHU: that's not true
  # For Windows 11 FR: Cloudbase-Init must run with the built-in `Administrateur` account, not `admin`.

3. Copy the files from [FilesForTemplates](./FilesForTemplates):
- `cloudbase-init.conf`
- `unattend.xml`
- any additional Windows preparation files needed by your template workflow

4. Open an elevated PowerShell session and set the execution policy to `RemoteSigned`:

```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope LocalMachine
```

5. Run `sysprep`.

6. Once the VM is powered off, convert it into a Proxmox template.

## Data Model
Main SQL migrations:
- [001-init.sql](./db/migrations/001-init.sql)
- [002-blueprints.sql](./db/migrations/002-blueprints.sql)
- [003-lifecycle.sql](./db/migrations/003-lifecycle.sql)
- [004-classrooms.sql](./db/migrations/004-classrooms.sql)
- [005-lab-deployments.sql](./db/migrations/005-lab-deployments.sql)
- [006-template-os-type.sql](./db/migrations/006-template-os-type.sql)

The dashboard keeps track of applied migrations with `schema_migrations`.

### VM pool rollback cleanup

Migration `029-remove-vm-pools.sql` removes the pool inventory table and sequence,
the `pool_enabled` / `pool_size` template columns and deployment `pool_assignments`.
It is safe to run again or on an installation that never had pools. Existing lab
and template rows, Terraform state and migration history are retained.

Before starting the rollback dashboard (which applies migrations automatically),
stop workers running the pool implementation and let active jobs finish. Deploy
the rollback workers before resuming jobs. Back up the database before migration.
Proxmox inventory VMs are not deleted by this SQL cleanup; list and clean up any
unused inventory separately before discarding its database records. VMs already
assigned to labs must be retained.

## Repository Layout
- [dashboard/](./dashboard): UI and API server
- [workers/](./workers): BullMQ workers
- [terraform/](./terraform): Terraform Proxmox module
- [config/](./config): runtime configuration files
- [db/migrations/](./db/migrations): PostgreSQL schema and seed data

## Environment
Copy `.env.example` to `.env` and set at least:
- `REDIS_PASSWORD`
- `PROXMOX_API_URL`
- `PROXMOX_NODE`
- `PROXMOX_TLS_INSECURE`
- `PROXMOX_API_TOKEN_ID`
- `PROXMOX_API_TOKEN_SECRET`

Optional Proxmox node distribution:
- `PROXMOX_NODES` comma-separated target nodes, for example `pve01,pve02,pve03`
- `TERRAFORM_PARALLELISM` concurrent Terraform and Telmate provider operations, for example `20` for large multi-node deployments

To enable Keycloak authentication, also set:
- `SESSION_SECRET`
- `OIDC_ISSUER_URL`
- `OIDC_CLIENT_ID`

Example Keycloak values:
- `OIDC_ISSUER_URL=https://keycloak.example.com/realms/labfactory`
- `OIDC_CLIENT_ID=labfactory-dashboard`
- `OIDC_CLIENT_SECRET=<only for confidential clients>`

Optional Docker Hub cache (see [Docker Hub cache](#docker-hub-cache)):
- `DOCKER_REGISTRY_MIRRORS` comma-separated registry mirror URLs given to the Docker CE customization, for example `http://10.16.0.204:30500,http://10.16.0.205:30500`. `http://` mirrors are also added to Docker's `insecure-registries`. Invalid entries, URLs containing credentials and duplicates are ignored. Empty: no mirror is configured on the lab VMs.
- `REGISTRY_CACHE_STATS_URL` URL of the cache statistics service read by the dashboard, for example `http://registry-cache-stats:5002` when the cache runs in the same namespace as the dashboard. Empty: the Maintenance section and the sidebar indicator are hidden.

## Redis Security
Redis is used as the BullMQ backend and is expected to run behind the internal Docker network only.

Current security model:
- Redis is not published with `ports`, so it is not exposed on the host by default
- Redis requires authentication through `REDIS_PASSWORD`
- `dashboard`, `terraform-worker`, and `ansible-worker` use the same `REDIS_PASSWORD` value

When changing the Redis password in `.env`, restart the Redis and application services:

```bash
docker compose up -d redis dashboard ansible-worker terraform-worker
```

## Run
1. Install dependencies:

```bash
npm install
```

2. Start the stack:

```bash
docker compose up --build
```

3. Open:

```text
http://localhost:8080
```

## Notes
- PostgreSQL stores VM models, blueprints, classrooms, and prepared deployments.
- Redis stores BullMQ queue data.
- Redis should stay on the internal Docker network unless you also add network-level restrictions and secret management.
- `config/terraform-settings.json` is still mounted and available, but the old settings form is no longer used for operational parameters.
- The old `terraform-validator` service has been removed from the stack.
- The sidebar footer shows the version from `APP_VERSION`, set at image build time. Prod images show the release tag without its `v` prefix (for example `3.2.3`). Dev images show `<package.json version>-dev (<commit>)` when `package.json` is ahead of the last tag (for example `3.2.1-dev (fd05ca7)`), otherwise the `git describe --tags` output.

## Cleanup
- Stop containers:

```bash
docker compose down
```

- Stop containers and delete volumes:

```bash
docker compose down -v
```

- If you need to reset local Terraform cache/state used by the worker, remove:
  - `terraform/.terraform`
  - `terraform/.terraform-vars.json`
  - any local `terraform.tfstate*` artifacts if present

### Ansible Tasks customization

Drag **Ansible Tasks** onto a VM to add an ordered block of YAML tasks. Each block has a name, an enabled checkbox, a position and a YAML mapping of variables. Add the customization again for another block; use its **Edit** button to change its position or content. **Apply** checks YAML and the supported structure; save the blueprint to persist it. Existing deployed-blueprint locks apply.

Example Windows DNS fault (attach to the DNS server):

```yaml
tasks:
  - name: Deliberately point files at a misspelled hostname
    ansible.windows.win_dns_record:
      zone: alpinatech.local
      name: files
      type: CNAME
      value: srv1.alpintech.local
      state: present
```

Use fully qualified module names. Supply custom values such as `share_root: 'C:\Shares'` in **Variables**; quote Windows paths with single quotes. Variables are ordinary blueprint configuration, not a secret store. Guest credentials are supplied by LabFactory. A list of tasks or a mapping with a single `tasks` key is accepted. Conditions, loops, registered variables and `block`/`rescue`/`always` are supported. Full playbooks, external includes/roles, delegation, asynchronous tasks and overrides of connection variables are not supported. Limits: 20 blocks per VM, 64 KiB YAML and 16 KiB variables per block.

**Apply** checks YAML and the supported structure without submitting a job to the Ansible worker. Ansible syntax is checked automatically in the execution image before customization; syntax validation does not verify guest prerequisites or all runtime expressions. There is no automatic check-mode run or lint requirement.

All enabled blocks run automatically at the very end of customization, after Linux/Windows setup, uploaded files, reboots and domain creation/join have succeeded across the lab. A failed standard step or failed guest readiness blocks the custom phase. Blocks execute sequentially within a VM; up to five VMs execute concurrently, with no ordering guarantee between VMs. There is no on-demand execution action. A successfully injected fault counts as success even if the affected service is now broken.

Each successful block has a content-based checkpoint. **Resume incomplete customizations** preserves completed standard steps and blocks. A failed block is not automatically retried; an explicit resume reruns that whole block, including tasks that may already have taken effect. Design blocks accordingly. VM details show block status, duration and bounded output. `no_log: true` should be used for tasks handling sensitive output. A block has a 30-minute timeout.

Collections are pinned centrally in `ansible/collections.json` (JSON is also valid Ansible requirements YAML). The image includes `ansible.windows` 2.6.0 with `win_dns_record`, and `community.docker` 3.13.3; there is no runtime Galaxy installation. To use `docker_container`, configure Docker on the Linux VM first (the Docker CE customization also installs `python3-requests`). Modules can require additional guest packages or services. When the Docker Hub cache is configured, task blocks pull their images through it; the cache is removed from the VM after the task blocks (see [Docker Hub cache](#docker-hub-cache)).

Build and restart the Compose services after upgrading:

```sh
docker compose build
docker compose up -d
```

Compose builds `labfactory/custom-tasks:1` from `docker/custom-tasks/Dockerfile`. The Ansible worker needs the Docker CLI and Docker socket; the dashboard does not. Each validation/execution gets its own container, a read-only root filesystem, a temporary workspace volume and `/tmp`, limited CPU/memory/PIDs, no Linux capabilities and no application secrets or host mounts. Execution receives only that VM's connection credentials. Validation has networking disabled; execution uses the `bridge` network by default, which must reach the lab guests. Containers and their temporary volumes are removed on success, failure and cancellation. If Docker becomes unavailable during cleanup, the worker logs the container name for administrator cleanup.

Outside Compose, build the same image with `docker build -f docker/custom-tasks/Dockerfile -t labfactory/custom-tasks:1 .` and configure `ANSIBLE_TASKS_IMAGE` and optionally `ANSIBLE_TASKS_NETWORK` on the worker. Only trusted administrators should have access to the Docker worker's socket. Container networking does not restrict tasks to a particular subnet; use host/network policies if that isolation is required.

Inside Kubernetes, the worker automatically uses Kubernetes Jobs instead of Docker. `ANSIBLE_TASKS_BACKEND=kubernetes` makes this choice explicit. The dev/release pipelines publish `hurtlinb/labfactory:custom-tasks-<SHA/version>` and update the selected GitOps overlay with its image and the component from `deploy/kubernetes/custom-tasks`. This component assigns a dedicated worker service account, namespaced permissions to create/read/delete Jobs and create/delete input Secrets, and access to pod logs. Task pods use a separate unprivileged service account without an API token, UID 1000, a read-only filesystem, and only a per-Job Secret plus temporary memory storage. Inputs are owned by the Job for garbage collection. Syntax-check pods have ingress and egress denied by NetworkPolicy; execution pods can reach guests. No Docker daemon/socket or Kubernetes runtime change is needed.

Jobs have zero retries, a 120-second deadline for syntax validation or 30 minutes for execution, and a five-minute cleanup TTL as a fallback if the worker exits. Normal completion, failure and cancellation remove the Job and its Secret. Image-pull and API permission errors are reported as customization errors. `K8S_NAMESPACE` comes from the worker pod's namespace; private registries use the comma-separated `ANSIBLE_TASKS_IMAGE_PULL_SECRETS` setting. Kubernetes backend unit tests: `node --test tests/kubernetesTasks.test.js`.

Editable customizations show an edit action beside their value, like the VM's IP: hostname, timezone, second disk, domain controller/member, uploaded files and Ansible task blocks. Editors start with the current values. Existing blueprint locks still apply; Docker CE has no additional parameters to edit.

Tests: `node --test tests/ansibleTasks.test.js tests/ansibleTasks.ui.test.js tests/customizationRecovery.test.js`. With the execution image built and Docker running, enable the real container checks with `ANSIBLE_TASKS_DOCKER_TEST=1` when running `tests/ansibleTasks.docker.test.js`. The HTTP integration test (`tests/ansibleTasks.http.test.js`, enabled by `ANSIBLE_TASKS_HTTP_DOCKER_TEST=1`) creates and removes isolated PostgreSQL, Redis, dashboard and worker containers; first build the application as `labfactory/implementation-check:local` or set `ANSIBLE_TASKS_TEST_APP_IMAGE`.

### Upload File customization

Drag **Upload File** onto a Windows or Linux VM, choose a file and an absolute destination directory (for example `C:\LabFiles` or `/opt/lab/files`). **Upload** streams the file to application storage with upload progress, without saving the blueprint: like any other change, the file is attached to the VM by **Save blueprint**, and discarded with the other unsaved changes. Until then it waits in a staging area of the user who uploaded it (`staging/` under the file storage); a staged file never saved is removed after 24 hours, and saving later asks to upload it again. The lab guest password must be set when the blueprint is saved. Add the customization again to attach another file to the same VM. Each file has its own destination, edit button and remove button. Existing single-file configurations remain supported. Removing the customization takes effect when the blueprint is saved.

Ansible creates the destination directory, including missing parents, then copies the file with its original name. An existing file at that destination is replaced. Linux files are owned by the privileged Ansible user and use mode `0644`. On Linux, files are copied after the final reboot of the customization, because Ubuntu empties `/tmp` at boot; they are therefore present when the Ansible task blocks run.

File contents are stored on disk, never in PostgreSQL or Redis. PostgreSQL keeps only the file reference, name, size and destination in the VM configuration. Docker Compose mounts the persistent `blueprint-files` volume in the dashboard (read/write) and Ansible worker (read-only). For other deployments, mount the same persistent storage on both services and set `BLUEPRINT_FILES_DIR` to its path; the default is `data/blueprint-files` under the application root. Include that directory in backups alongside the database.

`BLUEPRINT_FILE_MAX_BYTES` sets the maximum size per file, default **1073741824 bytes (1 GiB)**. Uploads are streamed, including files of several hundred MiB. If using a reverse proxy, configure its request size and timeout accordingly. The dashboard allows up to one hour per HTTP request.

Uploads with a known size are checked against available storage before writing. Insufficient space, a full disk or an exhausted filesystem quota returns HTTP 507 with “Not enough storage space to upload this file. Contact your adminstrator.” Partial uploads are cleaned up and existing files are preserved. Concurrent uploads can still exhaust space after the initial check; write failures return the same explicit message.

Administrators can inspect **Maintenance > Uploaded files** to see each stored file, its linked blueprint and actual size, plus total file size, available space and storage volume capacity. The list loads when opening Maintenance and can be refreshed manually. Shared references are counted once; missing files and uploads still in progress or awaiting cleanup are marked separately.

Deleting a blueprint removes its stored files. Replacing a file or saving removal of a VM/customization removes files that are no longer referenced. Interrupted uploads are removed immediately; startup and hourly cleanup also remove orphaned files after crashes, and staged files older than 24 hours. Blueprints used by a deployment remain locked under the existing rules.

Validation: `node --test tests/blueprintFiles.test.js`. To include PostgreSQL integration tests, set `BLUEPRINT_FILES_TEST_DATABASE_URL` to a test database where the test runner may create and drop an isolated schema.

Windows customization keeps completion checkpoints for each VM, setup, uploaded file, reboot, reconnect and domain stage in its Ansible job. Temporary connection errors during setup or file copy receive up to three retries, after 15, 30 and 60 seconds, with a WinRM ping before each retry. Authentication, permission and storage failures stop immediately. File copy uses `win_copy` content checksums (`force: true`), so a completed transfer is not repeated when retrying after a lost response. Up to five VMs are customized concurrently.

Labs show successful, failed and pending customization counts. VM details show the operation/file, attempt, error and latest response. **Resume incomplete customizations** retries the same failed Ansible job, preserving successful VMs and completed Windows stages without rerunning Terraform. Linux resumes at the VM playbook boundary. The action is restricted to the lab owner or an administrator and rejects obsolete runs. Checkpoints remain available while the job is retained in Redis; clearing job history removes them. Jobs created before this feature do not have checkpoints and cannot use this action. Validation: `node --test tests/customizationRecovery.test.js`.

For the HTTP integration test, start an isolated dashboard with a test PostgreSQL database, Redis and file directory, then set `BLUEPRINT_FILES_TEST_DATABASE_URL`, `BLUEPRINT_FILES_TEST_API_URL`, and `BLUEPRINT_FILES_TEST_STORAGE` and run `node --test tests/blueprintFiles.http.test.js`. It uploads 300 MiB and checks save, replacement, customization removal and blueprint deletion.

Guest readiness probes (Windows WinRM, Linux SSH, and Windows reconnect) share a FIFO limit across all labs in each worker process. `GUEST_READINESS_CONCURRENCY` defaults to 4 (range 1?8). Each attempt releases its slot before retry backoff; cancelled queued probes never launch. This bounds readiness subprocess memory independently of Terraform and lab job concurrency.


### Docker CE customization

The Docker CE customization installs Docker CE from the official Docker apt repository, with `python3-requests` for the `community.docker` modules. On a freshly cloned VM, `unattended-upgrades` can hold the dpkg lock for several minutes. The apt tasks therefore wait up to 15 minutes for the lock and are retried (up to 45 times, every 20 seconds) on transient errors: dpkg lock held, failed downloads, DNS resolution failures, network timeouts and refused connections. Downloading the Docker GPG key is retried 20 times, every 15 seconds. Other apt errors fail immediately.

Linux customization order: Linux preparation (hostname, timezone, disk, Docker CE and its registry mirror), final reboot, copy of uploaded files, then Ansible task blocks once every VM of the lab is ready, then removal of the Docker Hub cache.

### Docker Hub cache

Labs that start many containers quickly reach Docker Hub's anonymous pull limit, which is counted per public IP address. LabFactory can configure a local pull-through cache as Docker's `registry-mirrors` on the lab VMs: each image is downloaded once from Docker Hub, then served by the cache to every lab.

The cache is a `registry:3` (Distribution) server in proxy mode, deployed on the RKE2 cluster with one instance per environment: `labfactory-dev` (NodePort `30500`) and `labfactory` (NodePort `30501`). Its manifests are kept outside this repository and outside GitOps (`Cluster RKE2/v2/registry-cache`, a common base and one overlay per environment, applied with `kubectl apply -k overlays/<env>`):
- the registry is exposed through a NodePort on the worker nodes, reachable from the lab VMs;
- images unused for 30 days are removed (`REGISTRY_PROXY_TTL=720h`), on a 30 GiB Longhorn volume with a single replica (StorageClass `longhorn-cache`: the data can be downloaded again);
- pulls are anonymous by default; Docker Hub credentials can be added to raise the limit (see `secrets.example.yaml`);
- a `registry-cache-stats` sidecar (ClusterIP service, port `5002`) reads the registry's Prometheus metrics and storage read-only and exposes them to the dashboard.

Configure `DOCKER_REGISTRY_MIRRORS` on the Ansible worker and `REGISTRY_CACHE_STATS_URL` on the dashboard (see [Environment](#environment)). Only the official Docker Hub registry is cached; images from other registries (`ghcr.io`, `quay.io`, ...) are pulled directly. If the cache is unreachable, Docker falls back to Docker Hub.

Students must not keep access to the cache. After the Ansible task blocks, LabFactory removes the mirrors from `/etc/docker/daemon.json` on each Linux VM with Docker CE, reloads Docker (running containers are not restarted) and checks with `docker info` that the mirror is no longer used. The `registry-mirrors` and `insecure-registries` keys are kept as empty lists, because a Docker reload ignores keys removed from the file. A removal failure marks the VM as failed; **Resume incomplete customizations** reruns only the removal. Images already pulled remain on the VM.

Administrators can inspect **Maintenance > Docker Hub cache**: number of cached images, space used and available, layer hit ratio, data downloaded from Docker Hub and served to lab VMs, and the list of images with their tags, platforms, expiry and size. Counters restart from zero when the registry restarts. The sidebar shows a **Docker cache** indicator when `REGISTRY_CACHE_STATS_URL` is set.

Validation: `node --test tests/dockerRegistryMirrors.test.js tests/dockerMirrorCleanup.test.js tests/registryCache.test.js`.


### VM snapshots

Deployment **Details** provides Create, Delete and Restore snapshot actions for each VM, available to the deployment owner and administrators. LabFactory manages one snapshot named `labfactory` per VM; delete it before creating another. Other Proxmox snapshots are left untouched. Snapshots save disks and configuration, without RAM. Restore discards subsequent changes (including guest password changes) and restarts the VM if it was running. The displayed blueprint credentials are not rewritten by a rollback.

The interface follows the Proxmox task until completion and reports failures. Actions are disabled while the deployment is busy, the VM is locked or snapshot status cannot be read. Storage must support snapshots; the Proxmox API token needs VM.Audit, VM.Snapshot and VM.Snapshot.Rollback permissions on the VMs (and VM.PowerMgmt to restart on restore). No database migration is required.

Validation: `node --test tests/vmSnapshots.test.js tests/vmSnapshots.api.test.js tests/vmBulkActions.test.cjs`.


### Blueprint deployment duration

Blueprint cards and the Deploy dialog show the arithmetic mean of successful full lab deployment durations, including guest readiness and Ansible customization. Each run is measured once, from actual Terraform execution to the end of customization (or Terraform completion when no customization is required). Initial queue/lock waiting is excluded for new measurements; waiting between phases and any retry/resume interval are included. Individual workplace redeployments, failed readiness and incomplete customization are excluded. The sample count is available in the card tooltip and the Deploy dialog. This is a historical average across classroom sizes, not a guarantee for the selected classroom.

Migration `030-blueprint-deployment-durations.sql` creates persistent measurements; they survive lab destruction and queue history cleanup. The dashboard imports completed Terraform/Ansible jobs still retained in Redis at startup and every five minutes, matching by deployment and run ID. Historical imports use the recorded Terraform processing timestamp. Old samples cannot be recovered after job history or the associated deployment has already been deleted. New samples are recorded by both workers. Restart the dashboard (to run migrations) and both workers when deploying this change.

Validation: `node tests/deploymentDurations.test.js` and `node tests/dashboardUx.test.js`.
