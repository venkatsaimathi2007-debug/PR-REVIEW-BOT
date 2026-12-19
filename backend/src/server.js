import express from "express";

const app = express();

const PORT = 3000;

app.get("/health", (req, res) => {
    res.status(200).json({
        status: "success",
        message: "PR Review Bot is running"
    });
});

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});