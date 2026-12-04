// The name the operator sees in the macOS app menu and About panel. Pure — no Electron import — so it is
// unit-tested directly.
//
// Electron labels the role-based app menu ("About …", "Hide …", "Quit …") and the About panel with app.name, which
// comes from the npm package name "solomon-desktop". The Mac fresh-install audit (D7) saw "Quit solomon-desktop".
// The fix spells the labels out; it does NOT rename the Electron app: app.setName (or a top-level productName)
// would also change the default userData folder and the keychain "Safe Storage" entry Electron derives from the
// name, orphaning the operator's profile, secrets and portal cookies. Which profile folder a launch uses is
// unchanged (see the gap catalog: separating the dev and packaged profiles is an open operator decision).

export const SOLOMON_DISPLAY_NAME = 'Solomon';

/** The macOS app menu with "Solomon" in its labels (role 'appMenu' alone would print app.name, "solomon-desktop"). */
export function darwinAppMenuItem(name = SOLOMON_DISPLAY_NAME) {
  return {
    role: 'appMenu',
    label: name,
    submenu: [
      { role: 'about', label: `About ${name}` },
      { type: 'separator' },
      { role: 'services' },
      { type: 'separator' },
      { role: 'hide', label: `Hide ${name}` },
      { role: 'hideOthers' },
      { role: 'unhide' },
      { type: 'separator' },
      { role: 'quit', label: `Quit ${name}` },
    ],
  };
}
