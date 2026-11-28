// Local, unsigned packages only: `pnpm --filter @ode/desktop dist:linux|dist:win|dist:mac|dist:dir`.
// There is no publish target and no update feed: Open Ode Agent never checks for or downloads updates by itself.
// Signing (if your organization needs it) is configured by you through electron-builder's own environment variables.
export default {
  appId: 'dev.ode-agent.desktop',
  productName: 'Open Ode Agent',
  executableName: 'ode-agent',
  copyright: 'Copyright © Open Ode Agent contributors (MIT)',
  directories: { output: 'release/${version}', buildResources: 'build' },
  files: ['out/**', 'package.json', '!**/*.map'],
  asarUnpack: ['**/node_modules/@vscode/ripgrep*/**', '**/*.wasm'],
  extraResources: [{ from: 'build/third-party', to: 'third-party', filter: ['**/*'] }],
  publish: null,
  electronUpdaterCompatibility: false,
  linux: { target: ['AppImage', 'deb'], category: 'Development', icon: 'build/icons', maintainer: 'Open Ode Agent contributors' },
  win: { target: ['nsis'], icon: 'build/icon.ico' },
  nsis: { oneClick: false, allowToChangeInstallationDirectory: true, perMachine: false },
  mac: { target: ['dmg', 'zip'], category: 'public.app-category.developer-tools', icon: 'build/icon.png', hardenedRuntime: true, entitlements: 'build/entitlements.mac.plist', entitlementsInherit: 'build/entitlements.mac.plist', identity: null },
}
