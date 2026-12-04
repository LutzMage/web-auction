-- The 34 cards of the Sokrig, Konigia and New Avalon families from sharp-tcg (data/cards/), as items (spec 003).
-- Starting price by rarity: C $40, B $70, A $100, S $140. Pictures: public/items/<id>.webp.
INSERT INTO "items" ("id", "name", "family", "starting_price") VALUES
  ('sokrig_archer', 'Archer', 'Sokrig', 100),
  ('sokrig_berserker', 'Berserker', 'Sokrig', 100),
  ('sokrig_bread', 'Bread', 'Sokrig', 40),
  ('sokrig_captain', 'Captain', 'Sokrig', 140),
  ('sokrig_catapult_strike', 'Catapult Strike', 'Sokrig', 140),
  ('sokrig_relief', 'Relief!', 'Sokrig', 70),
  ('sokrig_shield', 'Shield', 'Sokrig', 70),
  ('sokrig_spear_blow', 'Spear Blow', 'Sokrig', 100),
  ('sokrig_sword_slash', 'Sword Slash', 'Sokrig', 70),
  ('sokrig_war_horn', 'War Horn', 'Sokrig', 140),
  ('sokrig_warrior', 'Warrior', 'Sokrig', 70),
  ('konigia_ant', 'Ant Warrior', 'Konigia', 70),
  ('konigia_armor', 'Tribal Armor', 'Konigia', 140),
  ('konigia_blood', 'Blood Thirst', 'Konigia', 100),
  ('konigia_eye', 'Eye of the Sky', 'Konigia', 140),
  ('konigia_fangs', 'Golden Fangs', 'Konigia', 100),
  ('konigia_nature', 'Call of Nature', 'Konigia', 70),
  ('konigia_sandals', 'Feather Sandals', 'Konigia', 100),
  ('konigia_spider', 'Spider Ambusher', 'Konigia', 70),
  ('konigia_tiger', 'Tiger Queen', 'Konigia', 140),
  ('konigia_veil', 'Veil of the Night', 'Konigia', 70),
  ('konigia_water', 'Wann''s Lake Water', 'Konigia', 40),
  ('konigia_wolf', 'Wolf Tracker', 'Konigia', 100),
  ('new_avalon_barrage', 'Tactic Barrage', 'New Avalon', 70),
  ('new_avalon_barricade', 'Barricade Drop Pod', 'New Avalon', 70),
  ('new_avalon_cataphatic', 'Cataphatic', 'New Avalon', 70),
  ('new_avalon_gadget', 'Anti Vermin 2000: Gadget', 'New Avalon', 100),
  ('new_avalon_launcher', 'Apolium Launcher', 'New Avalon', 40),
  ('new_avalon_localizer', 'Fuzzy Barrage Localizer', 'New Avalon', 100),
  ('new_avalon_skybiker', 'Skybiker', 'New Avalon', 100),
  ('new_avalon_sniper', 'Sniper', 'New Avalon', 140),
  ('new_avalon_techno', 'Anti Vermin 2000: Techno', 'New Avalon', 100),
  ('new_avalon_trickery', 'Anti Vermin 2000: Trickery', 'New Avalon', 140),
  ('new_avalon_true_shot', 'True Shot', 'New Avalon', 70)
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint
-- Seats taken before this migration get their $500 wallet too.
INSERT INTO "room_wallets" ("room_id", "user_id")
SELECT "room_id", "user_id" FROM "room_members" WHERE "left_at" IS NULL
ON CONFLICT DO NOTHING;
