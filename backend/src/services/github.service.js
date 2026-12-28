
export async function getPullRequestFiles(owner, repo, pullNumber) {

    const token = process.env.GITHUB_TOKEN;

    const headers = {
        Accept: "application/vnd.github+json"
    };

    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }

    const allFiles = [];
    let page = 1;

    while (true) {

        const url = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullNumber}/files?per_page=100&page=${page}`;

        const response = await fetch(url, {
            headers
        });

        if (!response.ok) {
            throw new Error(`GitHub API error: ${response.status}`);
        }

        const files = await response.json();

        allFiles.push(...files);

        const linkHeader = response.headers.get("link");

        if (!linkHeader || !linkHeader.includes('rel="next"')) {
            break;
        }

        page++;
    }

    return allFiles;
}
