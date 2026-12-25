# The app on this Mac at its first start, as three different owners would see it.
node .lab/real-app.mjs 2>&1 | tee "$PICTURES/real-app.txt"; exit ${PIPESTATUS[0]}
