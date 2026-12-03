import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";

const GuestLogin = z.object({ name: z.string().trim().min(2).max(20) });

export const { handlers, auth, signIn, signOut } = NextAuth({
  providers: [
    // Guest login: every sign-in creates a new player. Add an OAuth provider if bans must stick to a real account.
    Credentials({
      name: "Guest",
      credentials: { name: { label: "Nickname" } },
      async authorize(credentials) {
        const parsed = GuestLogin.safeParse(credentials);
        if (!parsed.success) return null;
        const [user] = await db.insert(users).values({ name: parsed.data.name }).returning();
        return { id: user.id, name: user.name };
      },
    }),
  ],
  callbacks: {
    // The default session drops the user id; the game needs it to tell players apart.
    session({ session, token }) {
      if (token.sub) session.user.id = token.sub;
      return session;
    },
  },
});
