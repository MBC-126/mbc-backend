BEGIN;
CREATE SCHEMA IF NOT EXISTS mbc_sites;
CREATE TABLE IF NOT EXISTS mbc_sites.site (
  code text PRIMARY KEY CHECK (code ~ '^[a-z0-9-]{1,48}$'),
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  timezone text NOT NULL DEFAULT 'Europe/Paris',
  menus_enabled boolean NOT NULL DEFAULT true,
  notices_enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS mbc_sites.content_site (
  site text NOT NULL REFERENCES mbc_sites.site(code),
  kind text NOT NULL,
  document_id text NOT NULL,
  PRIMARY KEY(kind, document_id)
);
CREATE INDEX IF NOT EXISTS content_site_by_site ON mbc_sites.content_site(site,kind);
-- Only undecided ownership proposals live here. Decisions are retained in the audit log.
CREATE TABLE IF NOT EXISTS mbc_sites.content_proposal (
  id uuid PRIMARY KEY,
  site text NOT NULL REFERENCES mbc_sites.site(code),
  kind text NOT NULL,
  document_id text NOT NULL,
  row_id integer NOT NULL,
  revision text NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  author text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(kind, document_id)
);
CREATE INDEX IF NOT EXISTS content_proposal_site ON mbc_sites.content_proposal(site,created_at);
CREATE TABLE IF NOT EXISTS mbc_sites.membership (
  site text NOT NULL REFERENCES mbc_sites.site(code),
  subject text NOT NULL,
  role text NOT NULL CHECK (role IN ('member','editor','manager')),
  PRIMARY KEY (site, subject)
);
CREATE TABLE IF NOT EXISTS mbc_sites.equipment_owner (
  document_id text PRIMARY KEY, subject text NOT NULL, request_key text NOT NULL, equipment_id integer NOT NULL,
  signature text NOT NULL, UNIQUE(subject,request_key)
);
CREATE TABLE IF NOT EXISTS mbc_sites.booking_owner (
  document_id text PRIMARY KEY, site text NOT NULL REFERENCES mbc_sites.site(code),
  subject text NOT NULL, request_key text NOT NULL, UNIQUE(subject,request_key)
);
CREATE TABLE IF NOT EXISTS mbc_sites.access_request (
  site text NOT NULL REFERENCES mbc_sites.site(code),
  subject text NOT NULL,
  email text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','refused')),
  PRIMARY KEY (site, subject)
);
CREATE TABLE IF NOT EXISTS mbc_sites.management_request (
  site text NOT NULL REFERENCES mbc_sites.site(code),subject text NOT NULL,email text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','refused')),
  PRIMARY KEY(site,subject)
);
ALTER TABLE mbc_sites.management_request ADD COLUMN IF NOT EXISTS requested_role text NOT NULL DEFAULT 'manager' CHECK(requested_role IN ('manager','editor'));
-- Each credential belongs to one authorized sender, one site and one ingestion path.
CREATE TABLE IF NOT EXISTS mbc_sites.mail_source (
  token_hash text PRIMARY KEY CHECK (length(token_hash)=64),
  site text NOT NULL REFERENCES mbc_sites.site(code),
  sender text NOT NULL CHECK (sender ~ '^[a-z0-9._+-]+@intradef\.gouv\.fr$'),
  worker_public_key text NOT NULL CHECK (length(worker_public_key)=43),
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS mbc_sites.draft (
  id uuid PRIMARY KEY,
  site text NOT NULL REFERENCES mbc_sites.site(code),
  sender text NOT NULL,
  message_id text NOT NULL,
  menu_date date NOT NULL,
  meal text NOT NULL,
  version integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','published','rejected')),
  UNIQUE (site,sender,message_id,menu_date),
  UNIQUE (site,id)
);
CREATE TABLE IF NOT EXISTS mbc_sites.menu (
  site text NOT NULL,
  menu_date date NOT NULL,
  meal text NOT NULL,
  draft_id uuid NOT NULL,
  PRIMARY KEY (site,menu_date),
  FOREIGN KEY (site,draft_id) REFERENCES mbc_sites.draft(site,id)
);
CREATE TABLE IF NOT EXISTS mbc_sites.community_post (
  id uuid PRIMARY KEY, seq int GENERATED ALWAYS AS IDENTITY UNIQUE, site text NOT NULL REFERENCES mbc_sites.site(code),
  subject text NOT NULL, kind text NOT NULL CHECK(kind IN ('carpools','marketplace')),
  payload jsonb NOT NULL, signature text NOT NULL, request_key text NOT NULL, document_id text, reason text,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','published','rejected','withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(subject,request_key), UNIQUE(kind,document_id)
);
CREATE INDEX IF NOT EXISTS community_post_mine ON mbc_sites.community_post(site,kind,subject,seq);
CREATE INDEX IF NOT EXISTS community_post_review ON mbc_sites.community_post(site,kind,seq) WHERE state='pending';
CREATE TABLE IF NOT EXISTS mbc_sites.report_author (
  document_id text PRIMARY KEY, subject text NOT NULL
);
CREATE TABLE IF NOT EXISTS mbc_sites.audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site text NOT NULL REFERENCES mbc_sites.site(code),
  actor text NOT NULL,
  action text NOT NULL,
  detail jsonb NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS mbc_sites.login_attempt (
  state_hash text PRIMARY KEY, browser_hash text NOT NULL, nonce text NOT NULL,
  verifier text NOT NULL, mobile_challenge text, expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS mbc_sites.ticket (
  token_hash text PRIMARY KEY, challenge text NOT NULL, subject text NOT NULL,
  email text NOT NULL, expires timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS mbc_sites.session (
  token_hash text PRIMARY KEY, subject text NOT NULL, email text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('mobile','portal')), strong_at timestamptz, expires timestamptz NOT NULL
);
ALTER TABLE mbc_sites.session ADD COLUMN IF NOT EXISTS revoked boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS mbc_sites.notice (
  id uuid PRIMARY KEY, site text NOT NULL REFERENCES mbc_sites.site(code),
  updated_at timestamptz NOT NULL DEFAULT now(), author text NOT NULL, reviewer text, title text NOT NULL, body text NOT NULL,
  version integer NOT NULL DEFAULT 1, status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','published','rejected'))
);
ALTER TABLE mbc_sites.mail_source ADD COLUMN IF NOT EXISTS publications_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE mbc_sites.notice ADD COLUMN IF NOT EXISTS mail_sender text;
ALTER TABLE mbc_sites.notice ADD COLUMN IF NOT EXISTS mail_message text;
ALTER TABLE mbc_sites.notice ADD COLUMN IF NOT EXISTS prepared boolean NOT NULL DEFAULT true;
ALTER TABLE mbc_sites.notice ADD COLUMN IF NOT EXISTS show_notice boolean NOT NULL DEFAULT true;
ALTER TABLE mbc_sites.notice ADD COLUMN IF NOT EXISTS send_push boolean NOT NULL DEFAULT false;
ALTER TABLE mbc_sites.notice ADD COLUMN IF NOT EXISTS event_date date;
CREATE UNIQUE INDEX IF NOT EXISTS notice_source_message ON mbc_sites.notice(site,mail_sender,mail_message);
CREATE TABLE IF NOT EXISTS mbc_sites.inbox (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, site text NOT NULL REFERENCES mbc_sites.site(code),
  subject text NOT NULL, kind text NOT NULL, source text NOT NULL, state text NOT NULL, title text NOT NULL, detail text,
  created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz, UNIQUE(subject,site,kind,source,state)
);
CREATE INDEX IF NOT EXISTS inbox_by_owner ON mbc_sites.inbox(subject,id DESC);
CREATE TABLE IF NOT EXISTS mbc_sites.device (
  token text PRIMARY KEY, session_hash text NOT NULL REFERENCES mbc_sites.session(token_hash) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS mbc_sites.delivery (
  notice uuid NOT NULL REFERENCES mbc_sites.notice(id), device text NOT NULL REFERENCES mbc_sites.device(token) ON DELETE CASCADE,
  session_hash text NOT NULL REFERENCES mbc_sites.session(token_hash) ON DELETE CASCADE,
  attempts integer NOT NULL DEFAULT 0, due timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
  PRIMARY KEY (notice,device)
);
CREATE TABLE IF NOT EXISTS mbc_sites.booking_delivery (
  document_id text NOT NULL, status text NOT NULL CHECK(status IN ('confirmed','rejected')),
  site text NOT NULL REFERENCES mbc_sites.site(code), subject text NOT NULL,
  device text NOT NULL REFERENCES mbc_sites.device(token) ON DELETE CASCADE,
  session_hash text NOT NULL REFERENCES mbc_sites.session(token_hash) ON DELETE CASCADE,
  attempts integer NOT NULL DEFAULT 0, due timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
  PRIMARY KEY(document_id,status,device)
);
CREATE TABLE IF NOT EXISTS mbc_sites.referent (
  id uuid PRIMARY KEY, site text NOT NULL, subject text NOT NULL,
  function_label text NOT NULL, display_name text NOT NULL,
  FOREIGN KEY(site,subject) REFERENCES mbc_sites.membership(site,subject) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS referent_per_function ON mbc_sites.referent(site,subject,lower(function_label));
-- Each base keeps its own list of referent functions, seeded once with the four usual ones.
CREATE TABLE IF NOT EXISTS mbc_sites.referent_function (
  id uuid PRIMARY KEY, site text NOT NULL REFERENCES mbc_sites.site(code),
  label text NOT NULL, position integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS referent_function_label ON mbc_sites.referent_function(site,lower(label));
ALTER TABLE mbc_sites.site ADD COLUMN IF NOT EXISTS referent_functions_seeded boolean NOT NULL DEFAULT false;
INSERT INTO mbc_sites.referent_function(id,site,label,position)
  SELECT gen_random_uuid(),s.code,d.label,d.position FROM mbc_sites.site s
  CROSS JOIN (VALUES ('Président des Officiers',1),('Président des Sous-Officiers',2),('Président des Militaires du Rang',3),('Référent Mixité',4)) d(label,position)
  WHERE NOT s.referent_functions_seeded ON CONFLICT DO NOTHING;
-- Designations made before function lists existed keep their label as a function of their base.
INSERT INTO mbc_sites.referent_function(id,site,label,position)
  SELECT DISTINCT ON (r.site,lower(r.function_label)) gen_random_uuid(),r.site,r.function_label,100 FROM mbc_sites.referent r
  ON CONFLICT DO NOTHING;
UPDATE mbc_sites.site SET referent_functions_seeded=true WHERE NOT referent_functions_seeded;
-- A conversation links one agent to one named holder of a function. It outlives the designation:
-- both participants keep the history, but only an active designation accepts new messages.
-- Its content stays out of mbc_sites.audit, which managers can read.
CREATE TABLE IF NOT EXISTS mbc_sites.conversation (
  id uuid PRIMARY KEY, site text NOT NULL REFERENCES mbc_sites.site(code),
  referent_subject text NOT NULL, referent_name text NOT NULL, function_label text NOT NULL,
  agent_subject text NOT NULL, agent_label text NOT NULL,
  last_at timestamptz NOT NULL DEFAULT now(), last_author text NOT NULL,
  agent_read_at timestamptz, referent_read_at timestamptz,
  CHECK (agent_subject <> referent_subject)
);
-- The same conversations also link an agent to the author of a trip or a listing (topic carpools or marketplace).
ALTER TABLE mbc_sites.conversation ADD COLUMN IF NOT EXISTS topic text NOT NULL DEFAULT 'referent' CHECK (topic IN ('referent','carpools','marketplace'));
ALTER TABLE mbc_sites.conversation ADD COLUMN IF NOT EXISTS document_id text;
ALTER TABLE mbc_sites.conversation ADD COLUMN IF NOT EXISTS item_title text;
DROP INDEX IF EXISTS mbc_sites.conversation_thread;
CREATE UNIQUE INDEX IF NOT EXISTS conversation_referent_thread ON mbc_sites.conversation(site,referent_subject,lower(function_label),agent_subject) WHERE topic='referent';
CREATE UNIQUE INDEX IF NOT EXISTS conversation_item_thread ON mbc_sites.conversation(topic,document_id,agent_subject) WHERE topic<>'referent';
CREATE INDEX IF NOT EXISTS conversation_agent ON mbc_sites.conversation(agent_subject,last_at DESC);
CREATE INDEX IF NOT EXISTS conversation_referent ON mbc_sites.conversation(referent_subject,last_at DESC);
CREATE TABLE IF NOT EXISTS mbc_sites.conversation_message (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation uuid NOT NULL REFERENCES mbc_sites.conversation(id),
  author text NOT NULL, body text NOT NULL, request_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation,author,request_key)
);
CREATE TABLE IF NOT EXISTS mbc_sites.message_delivery (
  message bigint NOT NULL REFERENCES mbc_sites.conversation_message(id),
  subject text NOT NULL,
  device text NOT NULL REFERENCES mbc_sites.device(token) ON DELETE CASCADE,
  session_hash text NOT NULL REFERENCES mbc_sites.session(token_hash) ON DELETE CASCADE,
  attempts integer NOT NULL DEFAULT 0, due timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
  PRIMARY KEY (message,device)
);
-- A block applies to the pair across functions and bases. The blocked person is not told.
CREATE TABLE IF NOT EXISTS mbc_sites.message_block (
  blocker text NOT NULL, blocked text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker,blocked), CHECK (blocker <> blocked)
);
-- A report copies only the reported message. It goes to the managers of the base, or to the central
-- administration when a manager of that base takes part in the conversation.
CREATE TABLE IF NOT EXISTS mbc_sites.message_report (
  id uuid PRIMARY KEY, site text NOT NULL REFERENCES mbc_sites.site(code),
  message bigint NOT NULL REFERENCES mbc_sites.conversation_message(id), reporter text NOT NULL,
  author_label text NOT NULL, function_label text NOT NULL, body text NOT NULL, reason text NOT NULL,
  central boolean NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','closed')),
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (message,reporter)
);
COMMIT;

-- Temporary assignment elsewhere than the home base, declared by the agent with an end date.
CREATE TABLE IF NOT EXISTS mbc_sites.visit (
  subject text NOT NULL, site text NOT NULL REFERENCES mbc_sites.site(code), until date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (subject, site)
);

-- Proposals drafted by the n8n assistant. n8n waits on its resume link until a person validates, steers or abandons.
CREATE TABLE IF NOT EXISTS mbc_sites.proposal (
  id uuid PRIMARY KEY, site text NOT NULL REFERENCES mbc_sites.site(code), kind text NOT NULL CHECK (kind IN ('menu','notice')),
  origin text NOT NULL CHECK (origin IN ('portal','mail')), requester text NOT NULL, source text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'analyzing' CHECK (status IN ('analyzing','proposed','failed','approved','abandoned')),
  proposal jsonb, note text, instruction text, resume_url text, round integer NOT NULL DEFAULT 0,
  decided_by text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS proposal_by_site ON mbc_sites.proposal(site, status, updated_at DESC);
ALTER TABLE mbc_sites.proposal DROP CONSTRAINT IF EXISTS proposal_kind_check;
ALTER TABLE mbc_sites.proposal ADD CONSTRAINT proposal_kind_check CHECK (kind IN ('menu','notice','event'));
-- Addresses allowed to send content by mail. An address belongs to one base only: its mails can never reach another base.
CREATE TABLE IF NOT EXISTS mbc_sites.mail_sender (
  address text PRIMARY KEY CHECK (address ~ '^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  site text NOT NULL REFERENCES mbc_sites.site(code), added_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mail_sender_by_site ON mbc_sites.mail_sender(site);
-- An address may also validate its own proposals by replying « OK » to the proposal mail.
ALTER TABLE mbc_sites.mail_sender ADD COLUMN IF NOT EXISTS can_validate boolean NOT NULL DEFAULT false;
ALTER TABLE mbc_sites.proposal ADD COLUMN IF NOT EXISTS reply_hash text;
ALTER TABLE mbc_sites.proposal ADD COLUMN IF NOT EXISTS reply_expires timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS proposal_reply ON mbc_sites.proposal(reply_hash) WHERE reply_hash IS NOT NULL;

-- A notice can expire: end of day, tomorrow or a chosen date. Expired notices leave the app on their own.
ALTER TABLE mbc_sites.notice ADD COLUMN IF NOT EXISTS expires_at timestamptz;

-- Decision of the user: an editor or a manager publishes a notice directly, without a second reviewer.
ALTER TABLE mbc_sites.notice DROP CONSTRAINT IF EXISTS notice_check;
-- Bookings per person on the base (0: no limit), and whether place managers are exempt.
ALTER TABLE mbc_sites.site ADD COLUMN IF NOT EXISTS booking_limit integer NOT NULL DEFAULT 2 CHECK (booking_limit BETWEEN 0 AND 50);
ALTER TABLE mbc_sites.site ADD COLUMN IF NOT EXISTS booking_limit_managers_exempt boolean NOT NULL DEFAULT true;

-- Menus keep their structure: starter, main course, dessert and nutrition values per dish (the text meal stays as a fallback).
ALTER TABLE mbc_sites.draft ADD COLUMN IF NOT EXISTS courses jsonb;
ALTER TABLE mbc_sites.menu ADD COLUMN IF NOT EXISTS courses jsonb;

-- A permanent information can notify the people assigned to its base: a hidden companion notice carries the push and the bell entry.
ALTER TABLE mbc_sites.notice ADD COLUMN IF NOT EXISTS bulletin text;
-- When a person joined the base, for the manager's follow-up. Empty for people who joined before it was recorded.
ALTER TABLE mbc_sites.membership ADD COLUMN IF NOT EXISTS joined_at timestamptz;
ALTER TABLE mbc_sites.membership ALTER COLUMN joined_at SET DEFAULT now();
-- Welcome tour of the app, done once per account.
CREATE TABLE IF NOT EXISTS mbc_sites.onboarding (subject text PRIMARY KEY, done_at timestamptz NOT NULL DEFAULT now());
