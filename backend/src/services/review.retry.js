// Only these internal classifications reach last_error_code.
export function classifyFailure(error) {
    if (error.revision && error.cause) return classifyFailure(error.cause);
    if (error.rateLimited || error.status === 429) {
        return { code: "RATE_LIMIT", retry: true, retryAfter: error.retryAfter ?? (error.retryAt ? 0 : 60),
            retryAt: error.retryAt };
    }
    if (error.status >= 500 || error.status === 408) {
        return { code: "GITHUB_TRANSIENT", retry: true, retryAfter: error.retryAfter, retryAt: error.retryAt };
    }
    if (error.name === "TimeoutError" || error.name === "AbortError" || error.message === "fetch failed" ||
        /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR_.*)$/.test(error.cause?.code ?? error.code)) {
        return { code: "NETWORK", retry: true };
    }
    if (error.message === "Review capacity reached") return { code: "CAPACITY", retry: true };
    if (error.message === "Stale or incomplete PR") return { code: "OBSOLETE_REVISION" };
    return { code: error.status ? "GITHUB_REJECTED" : "REVIEW_FAILED" };
}

export function retrySeconds(attempt, random = Math.random) {
    const base = Math.min(300, 5 * 2 ** (attempt - 1));
    return base + Math.floor(random() * (Math.floor(base / 5) + 1));
}
