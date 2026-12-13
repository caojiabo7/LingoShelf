-- LingoShelf SQLite 数据库结构定义

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin', 'user')),
    preferred_target_lang TEXT NOT NULL DEFAULT 'zh-CN',
    llm_config_encrypted TEXT NOT NULL DEFAULT '',
    token_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    author TEXT NOT NULL DEFAULT '未知作者',
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '其他资料',
    source_lang TEXT NOT NULL DEFAULT 'en',
    difficulty TEXT NOT NULL DEFAULT '进阶',
    format TEXT NOT NULL CHECK (format IN ('epub', 'txt', 'md', 'pdf')),
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public', 'private')),
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    file_path TEXT NOT NULL,
    cover_path TEXT NOT NULL DEFAULT '',
    total_chapters INTEGER NOT NULL DEFAULT 0,
    word_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_books_visibility_category ON books(visibility, category);
CREATE INDEX IF NOT EXISTS idx_books_owner ON books(owner_id);

CREATE TABLE IF NOT EXISTS book_chapters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    chapter_index INTEGER NOT NULL,
    title TEXT NOT NULL,
    content_json TEXT NOT NULL,
    page_number INTEGER NOT NULL DEFAULT 0,
    UNIQUE(book_id, chapter_index)
);

CREATE INDEX IF NOT EXISTS idx_chapters_book ON book_chapters(book_id, chapter_index);

CREATE TABLE IF NOT EXISTS translation_cache (
    cache_key TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('word', 'sentence', 'paragraph')),
    source_lang TEXT NOT NULL,
    target_lang TEXT NOT NULL,
    engine TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS vocab_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    word TEXT NOT NULL,
    lemma TEXT NOT NULL DEFAULT '',
    phonetic TEXT NOT NULL DEFAULT '',
    audio_url TEXT NOT NULL DEFAULT '',
    pos TEXT NOT NULL DEFAULT '',
    translation TEXT NOT NULL DEFAULT '',
    context_meaning TEXT NOT NULL DEFAULT '',
    source_sentence TEXT NOT NULL DEFAULT '',
    target_lang TEXT NOT NULL DEFAULT 'zh-CN',
    book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
    book_title TEXT NOT NULL DEFAULT '',
    chapter_index INTEGER NOT NULL DEFAULT 0,
    sentence_index INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    repetitions INTEGER NOT NULL DEFAULT 0,
    interval_days INTEGER NOT NULL DEFAULT 0,
    ease_factor REAL NOT NULL DEFAULT 2.5,
    next_review_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, lemma, target_lang)
);

CREATE INDEX IF NOT EXISTS idx_vocab_user_review ON vocab_items(user_id, next_review_at);
CREATE INDEX IF NOT EXISTS idx_vocab_user_book ON vocab_items(user_id, book_id);

CREATE TABLE IF NOT EXISTS sentence_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    original_text TEXT NOT NULL,
    translated_text TEXT NOT NULL DEFAULT '',
    target_lang TEXT NOT NULL DEFAULT 'zh-CN',
    grammar_notes TEXT NOT NULL DEFAULT '',
    book_id INTEGER REFERENCES books(id) ON DELETE SET NULL,
    book_title TEXT NOT NULL DEFAULT '',
    chapter_index INTEGER NOT NULL DEFAULT 0,
    sentence_index INTEGER NOT NULL DEFAULT 0,
    tags TEXT NOT NULL DEFAULT '',
    repetitions INTEGER NOT NULL DEFAULT 0,
    interval_days INTEGER NOT NULL DEFAULT 0,
    ease_factor REAL NOT NULL DEFAULT 2.5,
    next_review_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sentences_user_review ON sentence_items(user_id, next_review_at);
CREATE INDEX IF NOT EXISTS idx_sentences_user_book ON sentence_items(user_id, book_id);

CREATE TABLE IF NOT EXISTS reading_progress (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    chapter_index INTEGER NOT NULL DEFAULT 0,
    scroll_ratio REAL NOT NULL DEFAULT 0.0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, book_id)
);

CREATE TABLE IF NOT EXISTS local_dict (
    word TEXT PRIMARY KEY,
    phonetic TEXT NOT NULL DEFAULT '',
    pos TEXT NOT NULL DEFAULT '',
    definition TEXT NOT NULL DEFAULT '',
    translation TEXT NOT NULL DEFAULT '',
    exam_tags TEXT NOT NULL DEFAULT '',
    collins INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS glossary_terms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    term TEXT NOT NULL,
    term_lower TEXT NOT NULL,
    translation TEXT NOT NULL,
    domain TEXT NOT NULL DEFAULT '通用',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, term_lower)
);

CREATE INDEX IF NOT EXISTS idx_glossary_user ON glossary_terms(user_id, domain);

CREATE TABLE IF NOT EXISTS known_words (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lemma TEXT NOT NULL,
    word TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(user_id, lemma)
);

CREATE INDEX IF NOT EXISTS idx_known_words_user ON known_words(user_id);

CREATE TABLE IF NOT EXISTS bookmarks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    chapter_index INTEGER NOT NULL DEFAULT 0,
    page_number INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'bookmark' CHECK (kind IN ('bookmark', 'highlight')),
    quote TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT 'amber' CHECK (color IN ('amber', 'green', 'blue')),
    rect_json TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_user_book ON bookmarks(user_id, book_id, chapter_index);

CREATE TABLE IF NOT EXISTS study_daily_logs (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    study_date TEXT NOT NULL,
    reading_seconds INTEGER NOT NULL DEFAULT 0,
    review_count INTEGER NOT NULL DEFAULT 0,
    vocab_added INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY(user_id, study_date)
);

CREATE INDEX IF NOT EXISTS idx_study_logs_user_date ON study_daily_logs(user_id, study_date);

