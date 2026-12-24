import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const DEMO_PROJECT_ID = 'demo-medicalzen';
const appletConfig = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8'));
const TARGET_DATABASE_ID = String(appletConfig.firestoreDatabaseId || '').trim();
if (!TARGET_DATABASE_ID || /^remixed-/i.test(TARGET_DATABASE_ID)) {
  console.error('Invalid or missing firestoreDatabaseId in firebase-applet-config.json.');
  process.exit(1);
}

const insideEmulators = Boolean(
  process.env.FIRESTORE_EMULATOR_HOST &&
    process.env.FIREBASE_AUTH_EMULATOR_HOST &&
    process.env.FIREBASE_STORAGE_EMULATOR_HOST
);

function run(cmd, args, extraEnv = {}) {
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
  if (res.error) {
    console.error(res.error);
    process.exit(1);
  }
  return res.status ?? 1;
}

if (insideEmulators) {
  const effectiveProject = process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '';
  if (effectiveProject && effectiveProject !== DEMO_PROJECT_ID) {
    console.error(
      `Refusing to run emulator tests against non-demo project "${effectiveProject}". Expected "${DEMO_PROJECT_ID}".`
    );
    process.exit(1);
  }

  const code = run('npx', ['--yes', 'tsx', '--test', 'tests/firebase.emulator.test.ts'], {
    MEDICALZEN_EMULATOR_PROJECT_ID: DEMO_PROJECT_ID,
    MEDICALZEN_EMULATOR_DATABASE_ID: TARGET_DATABASE_ID,
  });
  process.exit(code);
} else {
  if (!fs.existsSync('dist/index.html')) {
    const frontCode = run('npm', ['run', 'build']);
    if (frontCode !== 0) {
      process.exit(frontCode);
    }
  }

  const buildCode = run('npm', ['--prefix', 'functions', 'run', 'build']);
  if (buildCode !== 0) {
    process.exit(buildCode);
  }

  const emuCode = run('firebase', [
    'emulators:exec',
    '--project',
    DEMO_PROJECT_ID,
    '--only',
    'auth,firestore,functions,storage,hosting',
    'npm run test:emulator',
  ]);
  process.exit(emuCode);
}
