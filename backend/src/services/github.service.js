export const getPullRequestFiles = async (owner, repo, pullNumber) => {
    const url = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullNumber}/files`;

    const response = await fetch(url, {
        headers: {
            Accept: "application/vnd.github+json"
        }
    });

    if (!response.ok) {
        throw new Error(`GitHub API error: ${response.status}`);
    }

    const files = await response.json();

    return files;
};