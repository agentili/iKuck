import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiClientError } from '../api/apiClient';
import { useAuthStore } from '../auth/authStore';
import { useHouseStore } from '../house/houseStore';
import ErrorBanner from '../components/ui/ErrorBanner';
import PageSection from '../components/ui/PageSection';
import HouseDarkModeProvider from '../components/house/HouseDarkModeProvider';
import type { HouseRole } from '@ikuck/shared/contracts';

const roleLabel = (role: HouseRole): string => (role === 'admin' ? 'Amministratore' : 'Membro');

const errorMessage = (error: unknown): string => {
  if (error instanceof ApiClientError) {
    if (error.code === 'house_email_not_registered') return 'Questa email non è ancora registrata in iKuck.';
    if (error.code === 'house_user_already_member') return 'Questo account è già membro della casa.';
    if (error.code === 'house_user_already_in_house') return 'Questo account appartiene già a un’altra casa.';
    if (error.code === 'house_invite_required') return 'Usa il flusso di invito: crea un invito per email; la persona entrerà in casa solo dopo averlo accettato.';
    if (error.code === 'house_invite_not_found') return 'Invito non trovato o non più disponibile.';
    if (error.code === 'house_invite_expired') return 'Questo invito è scaduto. Chiedi a un admin di inviarne uno nuovo.';
    if (error.code === 'house_invite_not_pending') return 'Questo invito non è più in attesa di risposta.';
    if (error.code === 'house_email_not_verified') return 'Verifica la tua email prima di accettare l’invito.';
    if (error.code === 'house_last_admin_required') return 'La casa deve mantenere almeno un admin.';
    if (error.code === 'house_admin_required') return 'Solo un admin può eseguire questa azione.';
    if (error.code === 'rate_limited') return 'Troppe richieste. Riprova più tardi.';
    if (error.code === 'rate_limit_unavailable') return 'Verifica temporaneamente non disponibile. Riprova più tardi.';
    if (error.code === 'network_error') return 'Operazione non disponibile offline. Riprova quando torni online.';
  }
  return 'Non è stato possibile completare l’operazione. Riprova.';
};

export default function HousePage() {
  const user = useAuthStore((state) => state.user);
  const csrfToken = useAuthStore((state) => state.csrfToken);
  const houseState = useHouseStore((state) => state.state);
  const outgoingInvites = useHouseStore((state) => state.outgoingInvites);
  const incomingInvites = useHouseStore((state) => state.incomingInvites);
  const isLoading = useHouseStore((state) => state.isLoading);
  const storeError = useHouseStore((state) => state.error);
  const refresh = useHouseStore((state) => state.refresh);
  const create = useHouseStore((state) => state.create);
  const createInvite = useHouseStore((state) => state.createInvite);
  const respondToInvite = useHouseStore((state) => state.respondToInvite);
  const revokeInvite = useHouseStore((state) => state.revokeInvite);
  const importPersonalData = useHouseStore((state) => state.importPersonalData);
  const changeRole = useHouseStore((state) => state.changeRole);
  const removeMember = useHouseStore((state) => state.removeMember);
  const leave = useHouseStore((state) => state.leave);
  const [houseName, setHouseName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (user === null) return;
    void refresh().catch(() => undefined);
  }, [refresh, user]);

  useEffect(() => {
    if (storeError !== null) setError(errorMessage(storeError));
  }, [storeError]);

  const run = async (operation: () => Promise<void>, successMessage: string): Promise<void> => {
    setError(null);
    setMessage(null);
    try {
      await operation();
      setMessage(successMessage);
    } catch (operationError) {
      setError(errorMessage(operationError));
    }
  };

  const handleCreate = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (csrfToken === null) return;
    void run(async () => {
      await create(houseName, csrfToken);
      setHouseName('');
    }, 'Casa creata.');
  };

  const handleInvite = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (csrfToken === null) return;
    void run(async () => {
      await createInvite(inviteEmail, csrfToken);
      setInviteEmail('');
    }, 'Invito creato. La persona potrà accettarlo in app dopo aver verificato la sua email.');
  };

  if (user === null) {
    return (
      <HouseDarkModeProvider>
      <main id="main-content" className="ik-page mx-auto min-h-screen w-full max-w-3xl px-4 py-5 pb-24 text-[var(--ik-ink)] sm:px-6 sm:py-8 lg:px-8">
        <PageSection
          title="La mia casa"
          titleId="house-title"
          titleLevel="h1"
          description="Dispensa, spesa e piano condivisi in famiglia. Serve un account verificato."
          className="ik-page-section--bare sm:space-y-5"
        >
          <p className="mt-3 text-sm leading-relaxed text-[var(--ik-ink-muted)]">
            I dati ospite restano su questo dispositivo e non vengono importati automaticamente.
          </p>
          <Link to="/profile" className="ik-button-primary mt-5 inline-flex min-h-11 items-center px-5 py-2">Accedi o crea un account</Link>
        </PageSection>
      </main>
      </HouseDarkModeProvider>
    );
  }

  const isAdmin = houseState?.membership?.role === 'admin';

  return (
    <HouseDarkModeProvider>
    <main id="main-content" className="ik-page mx-auto min-h-screen w-full max-w-3xl px-4 py-5 pb-24 text-[var(--ik-ink)] sm:px-6 sm:py-8 lg:px-8">
      <div className="mb-5"><Link to="/profile" className="ik-back-link -ml-2 inline-flex min-h-11 items-center gap-1.5 px-3 text-sm hover:bg-[var(--ik-mist)]">← Torna al profilo</Link></div>
      <PageSection
        title={houseState?.house?.name ?? 'La mia casa'}
        titleId="house-title"
        titleLevel="h1"
        className="ik-page-section--bare sm:space-y-5"
      >
        {message !== null && <p role="status" className="mt-5 rounded-xl border border-[var(--ik-border-strong)] bg-[var(--ik-sage)] p-3 font-semibold text-[var(--ik-ink)]">{message}</p>}
        {error !== null && <ErrorBanner message={error} />}

        {incomingInvites.length > 0 && (
          <div className="mt-7 grid gap-3 border-t border-[var(--ik-border)] pt-6">
            <h2 className="text-xl font-semibold text-[var(--ik-ink)]">Inviti ricevuti</h2>
            <ul className="grid gap-3" aria-label="Inviti ricevuti">
              {incomingInvites.map((invite) => (
                <li key={invite.id} className="grid gap-3 ik-list-row p-3">
                  <div>
                    <p className="font-bold text-[var(--ik-ink)]">Invito alla casa “{invite.houseName}”</p>
                    <p className="mt-1 text-sm leading-relaxed text-[var(--ik-ink-muted)]">
                      Se accetti, entrerai nella casa e i tuoi dati funzionali già salvati nel tuo account (dispensa, spesa, attività, ricette salvate, preferenze alimentari e di ricetta, Piano e Diario) verranno trasferiti alla casa e condivisi con gli altri membri. L’identità e il consenso AI restano personali. Nessuna membership viene creata prima della tua accettazione.
                    </p>
                    <p className="mt-1 text-sm leading-relaxed text-[var(--ik-ink)]">
                      Attenzione: se accetti, i tuoi dati personali condivisibili verranno migrati nella Casa e saranno visibili e modificabili dai membri. All’uscita o alla rimozione riceverai una copia personale dei dati condivisi della Casa così come sono in quel momento, e la Casa conserverà i suoi: le modifiche successive non si sincronizzeranno più tra le due copie.
                    </p>
                    <p className="mt-1 text-sm font-semibold text-[var(--ik-ink)]">Nessun dato si muove finché non accetti.</p>
                    <p className="mt-1 text-sm text-[var(--ik-ink-muted)]">Invito valido 7 giorni. Scade il {new Date(invite.expiresAt).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}.</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button type="button" disabled={isLoading || csrfToken === null} onClick={() => { if (window.confirm(`Accettare l’invito alla casa “${invite.houseName}”? I tuoi dati funzionali verranno trasferiti alla casa, saranno visibili e modificabili dai membri e se poi uscirai o verrai rimosso riceverai una copia personale dei dati condivisi e la Casa conserverà i suoi.`)) void run(() => respondToInvite(invite.id, 'accept', csrfToken ?? ''), 'Invito accettato. Benvenuto nella casa.'); }} className="ik-button-primary min-h-11 px-4 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)] disabled:cursor-wait disabled:opacity-60">Accetta invito</button>
                    <button type="button" disabled={isLoading || csrfToken === null} onClick={() => void run(() => respondToInvite(invite.id, 'decline', csrfToken ?? ''), 'Invito rifiutato.')} className="min-h-11 rounded-full border border-[var(--ik-border-strong)] px-4 text-sm font-semibold text-[var(--ik-ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)] disabled:cursor-wait disabled:opacity-60">Rifiuta</button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {houseState === null ? (
          <form className="mt-7 grid gap-3" onSubmit={handleCreate}>
            <h2 className="text-xl font-semibold text-[var(--ik-ink)]">Crea una casa</h2>
            <p className="text-[var(--ik-ink-muted)]">Dispensa, spesa, piano e ricette condivisi con chi aggiungi.</p>
            <details className="ik-house-details">
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-[var(--ik-ink)]">Cosa viene condiviso</summary>
              <p className="pb-2 text-sm leading-relaxed text-[var(--ik-ink-muted)]">La Casa condividerà dispensa, spesa, attività, ricette salvate, preferenze alimentari e di ricetta, Piano e Diario. Usa un unico profilo alimentare e allergeni. I dati funzionali già salvati nel tuo account verranno trasferiti alla Casa quando la crei o ne entri a far parte, senza copie personali divergenti. I dati ospite presenti solo su questo dispositivo non vengono importati automaticamente: puoi scegliere l’importazione dal Profilo. L’identità, il consenso AI e le anteprime non salvate restano personali.</p>
            </details>
            <label className="grid gap-1 text-sm font-semibold text-[var(--ik-ink)]">
              Nome della casa
              <input value={houseName} onChange={(event) => setHouseName(event.target.value)} maxLength={80} required className="ik-input min-h-11 px-3 text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)]" />
            </label>
            <button type="submit" disabled={isLoading || csrfToken === null} className="ik-button-primary min-h-11 w-fit px-5 py-2 disabled:cursor-wait disabled:opacity-60">Crea casa</button>
          </form>
        ) : (
          <>
            <div className="mt-7 grid gap-3 border-t border-[var(--ik-border)] pt-6">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-xl font-semibold text-[var(--ik-ink)]">Membri</h2>
                <span className="text-sm font-semibold text-[var(--ik-ink-muted)]">Il tuo ruolo: {roleLabel(isAdmin ? 'admin' : 'member')}</span>
              </div>
              <ul className="grid gap-3" aria-label="Membri della casa">
                {houseState.members.map((member) => (
                  <li key={member.userId} className="flex flex-wrap items-center justify-between gap-3 ik-list-row p-3">
                    <div>
                      <p className="font-bold text-[var(--ik-ink)]">{member.displayName ?? member.email}</p>
                      {member.displayName !== null && <p className="text-sm text-[var(--ik-ink-muted)]">{member.email}</p>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-[var(--ik-mist)] px-2.5 py-1 text-xs font-semibold text-[var(--ik-ink)]">{roleLabel(member.role)}</span>
                      {isAdmin && member.userId !== user.id && (
                        <>
                          <button type="button" onClick={() => void run(() => changeRole(member.userId, member.role === 'admin' ? 'member' : 'admin', csrfToken ?? ''), 'Ruolo aggiornato.')} className="ik-button-secondary min-h-11 px-4 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)]">{member.role === 'admin' ? 'Declassa' : 'Promuovi'}</button>
                          <button type="button" onClick={() => { if (window.confirm('Rimuovere questa persona dalla casa? Riceverà una copia personale dei dati condivisi; la Casa conserverà i suoi.')) void run(() => removeMember(member.userId, csrfToken ?? ''), 'Persona rimossa.'); }} className="min-h-11 rounded-full border border-[var(--ik-tomato)] px-4 text-sm font-semibold text-[var(--ik-tomato)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)]">Rimuovi</button>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            {isAdmin && (
              <>
                <form className="mt-7 grid gap-3 border-t border-[var(--ik-border)] pt-6" onSubmit={handleInvite}>
                  <h2 className="text-xl font-semibold text-[var(--ik-ink)]">Invita persona</h2>
                  <p id="house-invite-hint" className="text-sm text-[var(--ik-ink-muted)]">La persona dovrà accettare l’invito in app con la sua email verificata: nessuna membership viene creata prima dell’accettazione. L’invito scade dopo 7 giorni.</p>
                  <label className="grid gap-1 text-sm font-semibold text-[var(--ik-ink)]">
                    Email della persona
                    <input type="email" value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} required aria-describedby="house-invite-hint" className="ik-input min-h-11 px-3 text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)]" />
                  </label>
                  <button type="submit" disabled={isLoading || csrfToken === null} className="ik-button-primary min-h-11 w-fit px-5 py-2 disabled:cursor-wait disabled:opacity-60">Invia invito</button>
                </form>
                {outgoingInvites.length > 0 && (
                  <div className="mt-7 grid gap-3">
                    <h3 className="text-base font-semibold text-[var(--ik-ink)]">Inviti in attesa</h3>
                    <ul className="grid gap-3" aria-label="Inviti in attesa">
                      {outgoingInvites.map((invite) => (
                        <li key={invite.id} className="flex flex-wrap items-center justify-between gap-3 ik-list-row p-3">
                          <div>
                            <p className="font-bold text-[var(--ik-ink)]">{invite.email}</p>
                            <p className="text-sm text-[var(--ik-ink-muted)]">Scade il {new Date(invite.expiresAt).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
                          </div>
                          <button type="button" disabled={isLoading || csrfToken === null} onClick={() => { if (window.confirm('Revocare questo invito?')) void run(() => revokeInvite(invite.id, csrfToken ?? ''), 'Invito revocato.'); }} className="min-h-11 rounded-full border border-[var(--ik-tomato)] px-4 text-sm font-semibold text-[var(--ik-tomato)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)] disabled:cursor-wait disabled:opacity-60">Revoca</button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            )}

            <div className="mt-7 grid gap-3 border-t border-[var(--ik-border)] pt-6">
              <h2 className="text-xl font-semibold text-[var(--ik-ink)]">Dati della casa</h2>
              <details className="ik-house-details">
                <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-[var(--ik-ink)]">Cosa viene condiviso</summary>
                <p className="pb-2 text-sm leading-relaxed text-[var(--ik-ink-muted)]">Dispensa, spesa, attività, ricette salvate, preferenze alimentari e di ricetta, Piano e Diario appartengono alla Casa. Un unico profilo alimentare e allergeni vale per tutti i membri, che possono creare, modificare ed eliminare questi contenuti, anche quelli di altre persone. L’identità e il consenso AI restano personali; le anteprime non salvate non vengono condivise.</p>
              </details>
              <button type="button" disabled={isLoading || csrfToken === null} onClick={() => void run(() => importPersonalData(csrfToken ?? ''), 'Importazione dati funzionali completata.')} className="ik-button-secondary min-h-11 w-fit px-5 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)] disabled:cursor-wait disabled:opacity-60">Riprova importazione dati funzionali</button>
            </div>

            <div className="mt-7 border-t border-[var(--ik-border)] pt-6">
              <button type="button" disabled={isLoading || csrfToken === null} onClick={() => { if (window.confirm('Lasciare la casa? Riceverai una copia personale dei dati condivisi; la Casa conserverà i suoi.')) void run(() => leave(csrfToken ?? ''), 'Hai lasciato la casa.'); }} className="min-h-11 rounded-full border border-[var(--ik-tomato)] px-5 py-2 font-semibold text-[var(--ik-tomato)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ik-focus)] disabled:cursor-wait disabled:opacity-60">Lascia la casa</button>
            </div>
          </>
        )}
      </PageSection>
    </main>
    </HouseDarkModeProvider>
  );
}
