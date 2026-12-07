import { DailyRecipeCard } from './DailyRecipeCard';
import ChefPantryRecipe from '../ai/ChefPantryRecipe';
import { localDateKey } from '../../storage/dailyRecipeStorage';

const formatToday = (): string => {
  const label = new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  return label.charAt(0).toUpperCase() + label.slice(1);
};

export const ChatView = () => (
  <main id="main-content" className="chef-chat-page mx-auto w-full max-w-2xl bg-[var(--ik-porcelain)]">
    <header className="px-4 pb-3 pt-6">
      <h1 className="text-[1.75rem] font-bold leading-tight tracking-[-0.02em] text-[var(--ik-ink)]">Oggi lo chef propone</h1>
      <p className="mt-1.5 max-w-prose text-sm leading-relaxed text-[var(--ik-ink-muted)]">
        <time dateTime={localDateKey()}>{formatToday()}</time> · una ricetta adatta alla tua dispensa
      </p>
    </header>
    <DailyRecipeCard />
    <ChefPantryRecipe />
  </main>
);

ChatView.displayName = 'ChatView';
