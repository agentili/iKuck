import { DailyRecipeCard } from './DailyRecipeCard';
import ChefPantryRecipe from '../ai/ChefPantryRecipe';
import { localDateKey } from '../../storage/dailyRecipeStorage';

const formatToday = (): string => {
  const label = new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  return label.charAt(0).toUpperCase() + label.slice(1);
};

export const ChatView = () => (
  <main id="main-content" className="chef-chat-page ik-chef-home mx-auto w-full max-w-2xl">
    <header className="ik-chef-masthead px-4 pb-5 pt-8 sm:pt-12">
      <p className="ik-dateline">
        <time dateTime={localDateKey()}>{formatToday()}</time>
      </p>
      <h1 className="ik-display-xl mt-2">Oggi lo chef propone</h1>
    </header>
    <DailyRecipeCard />
    <ChefPantryRecipe />
  </main>
);

ChatView.displayName = 'ChatView';
