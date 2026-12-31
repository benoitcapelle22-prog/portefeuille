import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

if (!supabaseUrl || !supabaseKey) {
  throw new Error('Variables VITE_SUPABASE_URL et VITE_SUPABASE_PUBLISHABLE_KEY manquantes dans .env.local');
}

// À lire avant createClient, qui retire ces informations de l'adresse.
const hash = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.hash.slice(1));
/** Le site a été ouvert depuis l'e-mail « mot de passe oublié ». */
export const openedFromRecoveryLink = hash.get('type') === 'recovery' && hash.has('access_token');
/** Le lien reçu par e-mail a été refusé (expiré, ou déjà utilisé). */
export const emailLinkRefused = hash.has('error_code') || hash.has('error');

export const supabase = createClient(supabaseUrl, supabaseKey);