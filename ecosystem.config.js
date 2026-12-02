/**
 * Konfigurasi PM2 untuk menjalankan Web Dashboard (`fb-web`) dan
 * Background Worker Playwright (`fb-worker` dengan dukungan `xvfb-run -a`).
 */
module.exports = {
  apps: [
    {
      name: "fb-web",
      script: "npm",
      args: "run start",
      cwd: __dirname,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "512M",
      env: {
        NODE_ENV: "production",
        PORT: process.env.PORT || "3000",
      },
    },
    {
      name: "fb-worker",
      script: "bash",
      args: [
        "-c",
        'if [ "${BROWSER_HEADLESS:-false}" = "false" ] && command -v xvfb-run >/dev/null 2>&1; then exec xvfb-run -a --server-args="-screen 0 1280x820x24" ./node_modules/.bin/tsx worker/index.ts; else exec ./node_modules/.bin/tsx worker/index.ts; fi',
      ],
      cwd: __dirname,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "900M",
      restart_delay: 5000,
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
