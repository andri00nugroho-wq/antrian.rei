import cluster from "node:cluster";
import fs from "node:fs";
import os from "node:os";

function detectEffectiveCpus() {
  try {
    const cpuMax = fs.readFileSync("/sys/fs/cgroup/cpu.max", "utf8").trim().split(/\s+/);
    if (cpuMax.length === 2 && cpuMax[0] !== "max") {
      const quota = Number.parseInt(cpuMax[0], 10);
      const period = Number.parseInt(cpuMax[1], 10);
      if (Number.isFinite(quota) && Number.isFinite(period) && quota > 0 && period > 0) {
        return quota / period;
      }
    }
  } catch {
    // Ignore when not running under cgroup v2
  }
  try {
    const quota = Number.parseInt(fs.readFileSync("/sys/fs/cgroup/cpu/cpu.cfs_quota_us", "utf8").trim(), 10);
    const period = Number.parseInt(fs.readFileSync("/sys/fs/cgroup/cpu/cpu.cfs_period_us", "utf8").trim(), 10);
    if (Number.isFinite(quota) && Number.isFinite(period) && quota > 0 && period > 0) {
      return quota / period;
    }
  } catch {
    // Ignore when not running under cgroup v1
  }
  return os.availableParallelism();
}

if (cluster.isPrimary) {
  const configured = Number.parseInt(process.env.WEB_CONCURRENCY ?? "", 10);
  const effectiveCpus = detectEffectiveCpus();
  const autoWorkers = Math.min(2, Math.max(1, Math.floor(effectiveCpus)));
  const workerCount = Number.isFinite(configured) && configured > 0 ? configured : autoWorkers;

  for (let i = 0; i < workerCount; i += 1) {
    cluster.fork();
  }

  const shutdown = () => {
    for (const worker of Object.values(cluster.workers ?? {})) {
      worker?.disconnect();
    }
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  cluster.on("exit", (worker) => {
    if (!worker.exitedAfterDisconnect) {
      cluster.fork();
    }
  });
} else {
  await import("./server.js");
}
