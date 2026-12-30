-- Run once as a schema administrator in pr_review_bot.
CREATE TABLE repositories (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    github_repository_id BIGINT UNSIGNED NOT NULL UNIQUE,
    full_name VARCHAR(512) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE pull_requests (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    repository_id BIGINT UNSIGNED NOT NULL,
    pr_number INT UNSIGNED NOT NULL CHECK (pr_number > 0),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_repository_pr (repository_id, pr_number),
    FOREIGN KEY (repository_id) REFERENCES repositories (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE reviews (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    pull_request_id BIGINT UNSIGNED NOT NULL,
    head_sha CHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    base_sha CHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    delivery_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    status ENUM('running', 'completed', 'partial', 'failed') NOT NULL,
    files_changed INT UNSIGNED NOT NULL DEFAULT 0,
    files_reviewable INT UNSIGNED NOT NULL DEFAULT 0,
    files_reviewed INT UNSIGNED NOT NULL DEFAULT 0,
    files_skipped INT UNSIGNED NOT NULL DEFAULT 0,
    files_failed INT UNSIGNED NOT NULL DEFAULT 0,
    failures_missing INT UNSIGNED NOT NULL DEFAULT 0,
    failures_source INT UNSIGNED NOT NULL DEFAULT 0,
    failures_analysis INT UNSIGNED NOT NULL DEFAULT 0,
    failures_mapping INT UNSIGNED NOT NULL DEFAULT 0,
    failures_limit INT UNSIGNED NOT NULL DEFAULT 0,
    finding_count INT UNSIGNED NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    KEY idx_revision (pull_request_id, head_sha, base_sha),
    KEY idx_delivery (delivery_id),
    FOREIGN KEY (pull_request_id) REFERENCES pull_requests (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Omit finding.code because even one source line can contain credentials.
CREATE TABLE findings (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    review_id BIGINT UNSIGNED NOT NULL,
    rule_id VARCHAR(255) NOT NULL,
    severity VARCHAR(32) NOT NULL,
    filename TEXT NOT NULL,
    line_number INT UNSIGNED NOT NULL CHECK (line_number > 0),
    column_number INT UNSIGNED NULL CHECK (column_number > 0),
    message TEXT NOT NULL,
    suggestion TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_review_severity (review_id, severity),
    FOREIGN KEY (review_id) REFERENCES reviews (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
