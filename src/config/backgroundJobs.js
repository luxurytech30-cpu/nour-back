// Unset preserves the existing production service. Explicit invalid values fail closed.
function backgroundJobsEnabled(env = process.env) {
  const value = env.BACKGROUND_JOBS_ENABLED;
  return value === undefined || String(value).trim().toLowerCase() === "true";
}

function jobsDisabledResult() {
  return { sent: false, skipped: true, reason: "background_jobs_disabled" };
}

module.exports = { backgroundJobsEnabled, jobsDisabledResult };
