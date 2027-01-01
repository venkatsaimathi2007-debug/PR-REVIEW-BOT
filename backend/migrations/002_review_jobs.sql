-- Run once after 001_initial_schema.sql on MySQL 8.0.16+.
CREATE TABLE review_jobs (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    delivery_id VARCHAR(128) NOT NULL CHECK (delivery_id REGEXP '^[a-zA-Z0-9-]+$'),
    github_repository_id BIGINT UNSIGNED NOT NULL CHECK (github_repository_id > 0),
    full_name VARCHAR(140) NOT NULL CHECK (
        full_name REGEXP '^[a-zA-Z0-9-]{1,39}/[a-zA-Z0-9_.-]{1,100}$'
        AND full_name NOT REGEXP '/[.]{1,2}$'
    ),
    pr_number INT UNSIGNED NOT NULL CHECK (pr_number > 0),
    head_sha CHAR(40) NOT NULL CHECK (head_sha REGEXP '^[0-9a-f]{40}$'),
    base_sha CHAR(40) NOT NULL CHECK (base_sha REGEXP '^[0-9a-f]{40}$'),
    status ENUM('pending', 'processing', 'retry_wait', 'completed', 'failed') NOT NULL DEFAULT 'pending',
    attempt_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    max_attempts SMALLINT UNSIGNED NOT NULL DEFAULT 3,
    available_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    lease_expires_at TIMESTAMP(3) NULL DEFAULT NULL,
    claim_token CHAR(36) NULL,
    last_error_code VARCHAR(64) NULL CHECK (last_error_code REGEXP '^[A-Z][A-Z0-9_]{0,63}$'),
    created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    -- Keep both schedulable states in one ordered index range.
    schedulable BOOLEAN GENERATED ALWAYS AS (status IN ('pending', 'retry_wait')) VIRTUAL,
    CHECK (max_attempts > 0 AND attempt_count <= max_attempts),
    CHECK ((status = 'processing' AND attempt_count > 0 AND claim_token IS NOT NULL
            AND lease_expires_at IS NOT NULL)
        OR (status <> 'processing' AND claim_token IS NULL AND lease_expires_at IS NULL)),
    UNIQUE KEY uq_job_delivery (delivery_id),
    UNIQUE KEY uq_job_claim (claim_token),
    KEY idx_job_schedule (schedulable, available_at, id),
    KEY idx_job_lease (status, lease_expires_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin;
