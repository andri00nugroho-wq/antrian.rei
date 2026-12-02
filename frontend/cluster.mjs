import cluster from "node:cluster";
import os from "node:os";

if (cluster.isPrimary) {
  const configured = Number.parseInt(process.env.WEB_CONCURRENCY ?? "", 10);
  const workerCount = Number.isFinite(configured) && configured > 0
    ? configured
    : Math.min(4, Math.max(2, os.availableParallelism()));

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
