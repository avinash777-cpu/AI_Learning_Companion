# Commit rule (applies to every change)

After every completed change:
1. Build and test (`npm run build` and `npm --prefix server run test`).
2. Stage the intended files.
3. Check that `git diff --cached | grep -cE "nvapi-|sb_secret_|eyJ[A-Za-z0-9_-]{20,}"` is 0 (no secrets in staged diff).
4. Commit with identity `git config user.name "Marumudi Avinash"` / `git config user.email "avinash.marumudi777@gmail.com"` (no Co-authored-by or AI credits).
5. `git push origin main` (never force).
6. Never commit `.env` files or a broken build.
