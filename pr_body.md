## Presa in carico
- Branch: hermes/91-house-consent (da main @ 2699ce4)
- Profilo: Hermes developer (predefinito)
- Modello: nvidia/nemotron-3-ultra-550b-a55b:free (Nemotron 3 Ultra free via OpenRouter)

## Causa radice (3 righe)
1. `addMember` in `backend/src/house/service.ts` chiamava `repository.addExistingMember` per qualsiasi utente registrato, creando membership e migrando dati senza consenso.
2. Nessun controllo impediva l'aggiunta diretta di utenti esistenti (email verificata o no, qualsiasi ruolo chiamante).
3. La membership unica bloccava l'utente target in quella Casa irreversibilmente.

## Blocco implementato
Aggiunto controllo in `service.addMember`: se l'utente target esiste (`repository.findUserByEmail` non nullo), rifiuta con `AuthServiceError('house_invite_required', 409, 'Direct addition is disabled; use the invitation flow when available')` **prima** di creare membership o migrare dati.

## File modificati
- `backend/src/auth/service.ts`: aggiunto `house_invite_required` a `AuthErrorCode`
- `backend/src/house/repository.ts`: aggiunto `findUserByEmail` a `HouseRepository` + implementazioni memory/Drizzle
- `backend/src/house/service.ts`: blocco sicurezza in `addMember`
- `backend/src/house/service.test.ts`: 3 nuovi test blocco + adattamento test esistenti (repository diretto per setup)
- `backend/src/routes/house.test.ts`: adattamento test route (repository diretto per setup, aspettative 409)
- `backend/src/routes/houseMigrationPending.tdd.test.ts`: rifattorizzato per testare retry via getState
- `backend/src/routes/mealPlanSharing.tdd.test.ts`: adattamento setup + test semplificato
- `backend/src/routes/mealPlanTimezoneSecurity.tdd.test.ts`: repository diretto per setup
- `frontend/src/pages/HousePage.tsx`: gestione errore `house_invite_required` + messaggio UI "L'aggiunta diretta è disabilitata in attesa del flusso inviti"
- `frontend/src/pages/HousePage.test.tsx`: fix match testo

## Evidenze
- Backend: test, lint, build ✅
- Frontend: test, lint, build ✅
- CI GitHub: in attesa

Refs #91