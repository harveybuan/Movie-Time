import type { NextAuthConfig } from 'next-auth';

import { normalizeAuthEnvironment } from '../env';

// Runs before NextAuth() reads AUTH_URL/AUTH_SECRET, in both the proxy and the route handlers.
normalizeAuthEnvironment();

export const authConfig = {
  session: { strategy: 'jwt' },
  pages: { signIn: '/' },
  providers: [],
  callbacks: {
    jwt({ token, user }) {
      if (user?.id) token.id = user.id;
      return token;
    },
    session({ session, token }) {
      if (typeof token.id === 'string') session.user.id = token.id;
      return session;
    },
  },
} satisfies NextAuthConfig;
