-- Windows pool: maximum age of a ready VM (global setting, user decision 2026-12-16).
-- A ready VM older than max_ready_age_days (counted from its creation, i.e. its first boot) is
-- destroyed and replaced. Reason: the stock VMs never reach the network (link_down=1), so a
-- Windows Server evaluation edition cannot complete its online activation, which is due within
-- 10 days of the first boot; after that it shuts down every hour (seen in prod on 2026-12-16,
-- template Win22v3: 50 ready VMs restarted every ~61 min by Proxmox HA).
-- NULL = no limit (behavior unchanged). Reserved/assigned VMs (labs) are never affected.
-- Idempotent (the migration runner may replay every file).
ALTER TABLE windows_pool_settings
  ADD COLUMN IF NOT EXISTS max_ready_age_days INTEGER CHECK (max_ready_age_days IS NULL OR max_ready_age_days BETWEEN 1 AND 365);
