import { parentPort } from "node:worker_threads";
import { analyzeFile, MappingError, FindingLimitError } from "./eslint.review.js";

parentPort.on("message", args => {
    try {
        parentPort.postMessage({ findings: analyzeFile(...args) });
    } catch (error) {
        let failure = "analysis";
        if (error instanceof FindingLimitError) failure = "limit";
        if (error instanceof MappingError) {
            failure = "mapping";
        }
        parentPort.postMessage({ failure });
    }
});
