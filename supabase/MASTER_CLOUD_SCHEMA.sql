-- ============================================================================
-- OpenHarnex — Master Cloud Database Schema (PostgreSQL / Supabase)
-- Single Source of Truth for Profiles, Conversations, Messages, Artifacts,
-- BYOK User Providers, Platform Providers, Smart Routers & Credit Guard.
-- Safe & Idempotent: Can be executed cleanly in Supabase SQL Editor.
--
-- SECURITY: this file is identical to migrations/0012. Always run
-- migrations/0013_security_hardening.sql, 0014_schema_reconciliation.sql,
-- 0015_single_credit_path.sql, 0016_credit_precision_and_admin.sql,
-- 0017_backend_integrity.sql and 0018_dynamic_token_billing.sql afterwards —
-- 0013 closes the profiles / user_providers / platform_providers RLS gaps
-- introduced here, 0014 restores the ledger-backed one-time 5-credit signup
-- grant shared by /api/session and public.ensure_user_credits(), 0015–0016 make
-- the credit engine ledger-only, 0017 fixes the admin credit RPCs and adds the
-- artifact uniqueness constraints and atomic append/activate functions, and
-- 0018 installs the per-model pricing registry, the provider billing policies
-- and the atomic settlement RPC the site bills every request with. Fresh
-- databases should apply migrations 0001 → 0018 in order rather than this file
-- alone.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- ۱. جدول مشخصات و پروفایل کاربران (Profiles)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    full_name TEXT,
    avatar_url TEXT,
    -- DEFAULT 5.00 matches app_settings.default_signup_credits and the
    -- ledger-backed grant in 0007 / 0014. Never 100.
    credits NUMERIC(12, 2) DEFAULT 5.00,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS full_name TEXT,
    ADD COLUMN IF NOT EXISTS avatar_url TEXT,
    ADD COLUMN IF NOT EXISTS credits NUMERIC(12, 2) DEFAULT 5.00,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- ----------------------------------------------------------------------------
-- ۲. جدول گفتگوها (Conversations)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    title TEXT NOT NULL DEFAULT 'گفتگوی جدید',
    mode TEXT DEFAULT 'auto' CHECK (mode IN ('auto', 'website', 'game', 'chat', 'thinking', 'deep_thinking')),
    model_id TEXT,
    provider_id TEXT,
    pinned BOOLEAN DEFAULT FALSE,
    archived BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS conversations_user_updated_idx
    ON public.conversations (user_id, pinned DESC, updated_at DESC);

-- ----------------------------------------------------------------------------
-- ۳. جدول پیام‌ها (Messages)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
    parent_id UUID,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT NOT NULL DEFAULT '',
    reasoning TEXT,
    files JSONB DEFAULT '[]'::jsonb,
    status TEXT DEFAULT 'completed' CHECK (status IN ('streaming', 'completed', 'error', 'interrupted')),
    tokens_used INT DEFAULT 0,
    model_id TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS messages_conversation_created_idx
    ON public.messages (conversation_id, created_at ASC);

-- ----------------------------------------------------------------------------
-- ۴. جدول نسخه‌های کد و پروژه‌های تولیدشده (Project Artifacts)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.project_artifacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
    message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
    version INT NOT NULL DEFAULT 1,
    file_path TEXT NOT NULL DEFAULT 'App.tsx',
    code_content TEXT NOT NULL,
    files JSONB DEFAULT '[]'::jsonb,
    preview_type TEXT DEFAULT 'react' CHECK (preview_type IN ('react', 'html', 'game')),
    is_current BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS project_artifacts_conversation_version_idx
    ON public.project_artifacts (conversation_id, version DESC);

CREATE INDEX IF NOT EXISTS project_artifacts_current_idx
    ON public.project_artifacts (conversation_id)
    WHERE is_current = TRUE;

-- ----------------------------------------------------------------------------
-- ۵. جدول پرووایدرهای اختصاصی کاربر (User Custom Providers - BYOK)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_providers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    base_url TEXT NOT NULL,
    api_key TEXT DEFAULT '',
    models JSONB DEFAULT '[]'::jsonb,
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE public.user_providers
    ADD COLUMN IF NOT EXISTS api_key TEXT DEFAULT '',
    ADD COLUMN IF NOT EXISTS models JSONB DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- ----------------------------------------------------------------------------
-- ۶. جدول پرووایدرهای پلتفرم و ادمین (Platform Providers)
--    جداسازی کامل نمایش عمومی (is_public) و دسترسی روتر (is_active_for_router)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_providers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    provider_type TEXT NOT NULL DEFAULT 'custom', -- groq, gemini, openrouter, mistral, openai, anthropic, custom
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL DEFAULT '',
    is_public BOOLEAN DEFAULT TRUE,            -- نمایش مستقیم در منوی انتخاب مدل کاربران
    is_active_for_router BOOLEAN DEFAULT TRUE, -- استفاده در استخر مدل‌های روتر هوشمند
    priority INT DEFAULT 1,
    rate_limit_rpm INT DEFAULT 60,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- همگام‌سازی ستون‌های معادل روی جدول providers موجود (در صورت وجود از مایگریشن‌های قبلی)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'providers'
  ) THEN
    ALTER TABLE public.providers
      ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS is_public_selectable BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS is_active_for_router BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- ۷. جدول روترهای هوشمند پلتفرم (Platform Routers)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_routers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    public_model_name TEXT NOT NULL UNIQUE, -- نامی که در سایدبار و انتخاب‌گر مدل نمایش داده می‌شود
    description TEXT,
    display_tag TEXT DEFAULT 'Agentic Pro',
    provider_ids UUID[] DEFAULT '{}',
    model_pool JSONB DEFAULT '[]'::jsonb,
    fallback_strategy TEXT DEFAULT 'priority_failover',
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- ۸. جدول تراکنش‌های اعتباری (Credit Transactions)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.credit_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
    request_id UUID,
    amount NUMERIC(12, 2) NOT NULL, -- منفی برای مصرف، مثبت برای شارژ
    status TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'refunded')),
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS credit_transactions_user_created_idx
    ON public.credit_transactions (user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- فعال‌سازی Row Level Security (RLS)
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_routers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_transactions ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- سیاست‌های امنیتی دسترسی (RLS Policies - Idempotent)
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS "Users access own profile" ON public.profiles;
CREATE POLICY "Users access own profile"
    ON public.profiles FOR ALL
    USING (auth.uid() = id)
    WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users access own conversations" ON public.conversations;
CREATE POLICY "Users access own conversations"
    ON public.conversations FOR ALL
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users access own messages" ON public.messages;
CREATE POLICY "Users access own messages"
    ON public.messages FOR ALL
    USING (
        EXISTS (
            SELECT 1 FROM public.conversations
            WHERE conversations.id = messages.conversation_id
              AND conversations.user_id = auth.uid()
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.conversations
            WHERE conversations.id = messages.conversation_id
              AND conversations.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users access own artifacts" ON public.project_artifacts;
CREATE POLICY "Users access own artifacts"
    ON public.project_artifacts FOR ALL
    USING (
        EXISTS (
            SELECT 1 FROM public.conversations
            WHERE conversations.id = project_artifacts.conversation_id
              AND conversations.user_id = auth.uid()
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.conversations
            WHERE conversations.id = project_artifacts.conversation_id
              AND conversations.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users access own providers" ON public.user_providers;
CREATE POLICY "Users access own providers"
    ON public.user_providers FOR ALL
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users access own credit logs" ON public.credit_transactions;
CREATE POLICY "Users access own credit logs"
    ON public.credit_transactions FOR SELECT
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Public read platform routers" ON public.platform_routers;
CREATE POLICY "Public read platform routers"
    ON public.platform_routers FOR SELECT
    USING (is_active = TRUE);

DROP POLICY IF EXISTS "Admins full access platform providers" ON public.platform_providers;
CREATE POLICY "Admins full access platform providers"
    ON public.platform_providers FOR ALL
    USING (
        COALESCE((auth.jwt() -> 'user_metadata' ->> 'is_admin')::boolean, false) = true
    );

-- ----------------------------------------------------------------------------
-- تابع اتمیک کسر کردیت فقط پس از تکمیل ۱۰۰٪ استریم (Phase 8: Atomic Credit Guard)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.settle_completed_stream_credit(
    p_user_id UUID,
    p_conversation_id UUID DEFAULT NULL,
    p_amount NUMERIC DEFAULT 1,
    p_description TEXT DEFAULT 'Completed AI response'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_updated INT := 0;
BEGIN
    IF p_amount <= 0 THEN
        RETURN TRUE;
    END IF;

    UPDATE public.profiles
       SET credits = credits - p_amount,
           updated_at = NOW()
     WHERE id = p_user_id
       AND credits >= p_amount;

    GET DIAGNOSTICS v_updated = ROW_COUNT;

    IF v_updated = 0 THEN
        RETURN FALSE;
    END IF;

    INSERT INTO public.credit_transactions (user_id, conversation_id, amount, status, description)
    VALUES (p_user_id, p_conversation_id, -ABS(p_amount), 'settled', p_description);

    RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.settle_completed_stream_credit(UUID, UUID, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_completed_stream_credit(UUID, UUID, NUMERIC, TEXT) TO service_role;

-- ----------------------------------------------------------------------------
-- تریگر خودکار ساخت پروفایل با ۵ کردیت هدیه در اولین ورود
-- (نسخه‌ی نهایی و ledger-backed در 0014_schema_reconciliation.sql است)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_full_name TEXT;
BEGIN
    v_full_name := COALESCE(
        new.raw_user_meta_data->>'full_name',
        new.raw_user_meta_data->>'name',
        split_part(COALESCE(new.email, 'user'), '@', 1)
    );

    INSERT INTO public.profiles (id, email, full_name, avatar_url, credits)
    VALUES (
        new.id,
        COALESCE(new.email, new.id::text || '@users.openharnex.local'),
        v_full_name,
        COALESCE(new.raw_user_meta_data->>'avatar_url', new.raw_user_meta_data->>'picture'),
        5
    )
    ON CONFLICT (id) DO UPDATE
    SET email = COALESCE(EXCLUDED.email, public.profiles.email),
        full_name = COALESCE(EXCLUDED.full_name, public.profiles.full_name),
        avatar_url = COALESCE(EXCLUDED.avatar_url, public.profiles.avatar_url),
        updated_at = NOW();

    -- اگر ستون display_name از مایگریشن قبلی وجود دارد، آن را هم پر کن
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'display_name'
    ) THEN
        EXECUTE 'UPDATE public.profiles SET display_name = COALESCE(display_name, $1) WHERE id = $2'
        USING v_full_name, new.id;
    END IF;

    -- همگام‌سازی موجودی اولیه در جدول user_credits: فقط ۵ کردیت، یک‌بار،
    -- همراه با ثبت در credit_ledger. تابع رسمی در 0014 تعریف شده است.
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'user_credits'
    ) THEN
        EXECUTE 'INSERT INTO public.user_credits (user_id, balance) VALUES ($1, 5.00) ON CONFLICT (user_id) DO NOTHING'
        USING new.id;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE PROCEDURE public.handle_new_user();
