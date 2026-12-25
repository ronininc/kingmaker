# Two looks at the sign-in on this Mac. 1. The app itself with the whole console behind it (stand-ins for the closed engine, Ollama
# and the mail service). 2. Every step of the window and its row in Customize, by a copy of the app that a small program drives.
a=0; b=0
node .lab/real-app.mjs 2>&1 | tee "$PICTURES/real-app.txt"; a=${PIPESTATUS[0]}
node .lab/steps.mjs 2>&1 | tee "$PICTURES/steps.txt"; b=${PIPESTATUS[0]}
echo "real app exit $a, steps exit $b"; [ $a = 0 ] && [ $b = 0 ]
