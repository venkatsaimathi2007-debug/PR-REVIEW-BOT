export const isSha = value => typeof value === "string" && /^[0-9a-f]{40}$/i.test(value);
const maxBytes = 128 * 1024;

async function request(repository, endpoint, deadline, limit = 4 * 1024 * 1024) {
    if (!/^[\w-]+\/[\w.-]+$/.test(repository) || /\/\.{1,2}$/.test(repository)) {
        throw new Error("Invalid repository");
    }
    const headers = { Accept: "application/vnd.github+json" };
    const token = process.env.GITHUB_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;

    const timeout = AbortSignal.timeout(3000);
    const signal = deadline ? AbortSignal.any([deadline, timeout]) : timeout;
    signal.throwIfAborted();
    const response = await fetch(`https://api.github.com/repos/${repository}/${endpoint}`, {
        headers, signal, redirect: "error"
    });
    if (!response.ok) {
        await response.body?.cancel();
        const error = new Error(`GitHub API error: ${response.status}`);
        error.status = response.status;
        const retry = response.headers.get("retry-after");
        const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
        error.rateLimited = response.status === 429 || (response.status === 403 && (exhausted || retry !== null));
        if (retry && /^\d+$/.test(retry)) error.retryAfter = Math.min(2147483646, Number(retry));
        else if (retry) error.retryAt = Math.ceil(Date.parse(retry) / 1000);
        if (exhausted) {
            error.retryAt = Math.max(error.retryAt || 0, Number(response.headers.get("x-ratelimit-reset")) || 0);
        }
        throw error;
    }

    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
        size += chunk.length;
        if (size > limit) throw new Error("Response too large");
        chunks.push(chunk);
    }
    return { data: JSON.parse(Buffer.concat(chunks).toString()), headers: response.headers };
}

export async function getPullRequest(repository, number, signal) {
    return (await request(repository, `pulls/${number}`, signal)).data;
}

export async function getPullRequestFiles(owner, repo, pullNumber, signal) {
    const allFiles = [];
    for (let page = 1; page <= 30; page++) {
        const endpoint = `pulls/${pullNumber}/files?per_page=100&page=${page}`;
        const { data, headers } = await request(`${owner}/${repo}`, endpoint, signal);
        allFiles.push(...data);
        if (!headers.get("link")?.includes('rel="next"')) return allFiles;
    }
    throw new Error("Incomplete PR file list");
}

export async function getFileSource(repository, filename, sha, blobSha, signal) {
    if (!isSha(sha) || !isSha(blobSha)) throw new Error("Invalid SHA");
    const parts = filename.split("/");
    if (parts.some(part => !part || part === "." || part === "..")) throw new Error("Invalid path");
    const path = parts.map(encodeURIComponent).join("/");
    const { data } = await request(repository, `contents/${path}?ref=${encodeURIComponent(sha)}`, signal, maxBytes * 2);
    if (data.type !== "file" || data.submodule_git_url) throw new Error("Unsupported file");
    if (data.size > maxBytes) throw new Error("File too large");
    if (data.sha !== blobSha) throw new Error("Blob mismatch");
    if (data.encoding !== "base64" || typeof data.content !== "string") throw new Error("Unsupported encoding");
    const encoded = data.content.replace(/[\r\n]/g, "");
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length !== data.size || bytes.toString("base64") !== encoded || bytes.includes(0)) {
        throw new Error("Invalid file content");
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}
