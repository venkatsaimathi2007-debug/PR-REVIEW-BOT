export function filterJavaScriptFiles(files) {
    return files.filter(file =>
        file.filename.endsWith(".js") &&
        file.status !== "removed" &&
        typeof file.patch === "string" &&
        file.patch.trim().length > 0
    );
}
