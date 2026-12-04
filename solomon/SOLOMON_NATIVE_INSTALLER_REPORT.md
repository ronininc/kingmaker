# SOLOMON NATIVE INSTALLER REPORT

## 1. Executive summary

Solomon now ships as a real Windows installer.

Main handoff file:

- [Solomon-Setup-1.0.0.exe](/C:/Users/robbi/Documents/Playground/SOLOMON_PHASE_ZERO_OPERATOR_RUNTIME/SOLOMON_CUSTOMER_RUNTIME/desktop/dist/Solomon-Setup-1.0.0.exe)

The installed app starts its own local backend, opens the first-run flow, shows Terms, and keeps Solomon in safe mode until setup is complete.

## 2. Packaging strategy chosen

Electron was used because it let Solomon keep:

- the current backend
- the current frontend
- the current first-run flow
- the current safe startup logic

This avoided a major rewrite.

## 3. What artifact was produced

Produced artifacts:

- installer: [Solomon-Setup-1.0.0.exe](/C:/Users/robbi/Documents/Playground/SOLOMON_PHASE_ZERO_OPERATOR_RUNTIME/SOLOMON_CUSTOMER_RUNTIME/desktop/dist/Solomon-Setup-1.0.0.exe)
- unpacked validation app: [win-unpacked](/C:/Users/robbi/Documents/Playground/SOLOMON_PHASE_ZERO_OPERATOR_RUNTIME/SOLOMON_CUSTOMER_RUNTIME/desktop/dist/win-unpacked)

## 4. How installation works

The user opens the installer and follows a normal Windows install flow.

After install:

- Solomon appears as a normal local app
- the user does not need a terminal
- runtime files stay inside the app package
- writable data goes to the local Solomon app-data area

## 5. How first launch works

On first launch the packaged app:

1. starts the bundled backend
2. waits for backend health
3. opens the first-run shell
4. shows Terms
5. shows device activation and first-service onboarding

If no activation token is present, Solomon still works in safe local mode.

## 6. How backend/runtime is managed

The desktop shell:

- creates the local runtime home
- prepares the local env file
- starts the backend in the background
- waits for `/api/health`
- stops the backend when the app closes

## 7. What was validated

Validated in packaged mode:

- server build passed
- app build passed
- desktop bundle build passed
- Windows installer build passed
- packaged app launched
- packaged backend started
- packaged `/api/health` passed
- packaged `/api/config` passed
- packaged first-run welcome appeared
- packaged Terms appeared
- packaged onboarding appeared
- packaged license posture was visible
- packaged recognition worked
- incomplete connector validation failed safely
- packaged evaluation returned a valid governed response

## 8. What remains platform-specific

This pass is Windows-first.

Not included yet:

- macOS installer
- Linux installer
- signed Windows build

## 9. Remaining limitations

- The installer is real, but it is unsigned.
- Outside connector proof still depends on a valid activation token and real provider credentials.
- Safe local mode is still the default until the operator completes setup.

## 10. Exact next step for distribution handoff

Send:

- [Solomon-Setup-1.0.0.exe](/C:/Users/robbi/Documents/Playground/SOLOMON_PHASE_ZERO_OPERATOR_RUNTIME/SOLOMON_CUSTOMER_RUNTIME/desktop/dist/Solomon-Setup-1.0.0.exe)

Tell the recipient to:

1. install Solomon
2. open Solomon
3. accept the Terms
4. add the activation token for that install if they will test outside connectors
5. connect and validate the first real service
