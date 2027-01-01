-- NULL preserves existing reviews and permits independent synchronous executions.
ALTER TABLE reviews
    ADD COLUMN review_job_id BIGINT UNSIGNED NULL,
    ADD UNIQUE KEY uq_reviews_job (review_job_id),
    ADD CONSTRAINT fk_reviews_job FOREIGN KEY (review_job_id) REFERENCES review_jobs (id);
