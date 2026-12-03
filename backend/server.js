require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { ApolloServer } = require("@apollo/server");
const { expressMiddleware } = require("@as-integrations/express5");

const connectDB = require("./config/db");
const { redisClient, connectRedis } = require("./config/redis");
const resolvers = require("./graphql/resolvers");
const typeDefs = require("./graphql/typeDefs");
const { getUserFromRequest } = require("./middleware/auth");
const authRoutes = require("./routes/auth");
const taskRoutes = require("./routes/tasks");

const app = express();
const PORT = process.env.PORT || 5000;

let initialization;
let apolloMiddleware;

const initialize = () => {
    if (!initialization) {
        initialization = (async () => {
            await connectDB();

            // Redis is optional. Only connect when a hosted Redis URL is configured.
            if (process.env.REDIS_URL) {
                await connectRedis();
            }

            const apolloServer = new ApolloServer({ typeDefs, resolvers });
            await apolloServer.start();

            apolloMiddleware = expressMiddleware(apolloServer, {
                context: async ({ req }) => ({ user: getUserFromRequest(req) })
            });
        })();
    }

    return initialization;
};

const rateLimiter = async (req, res, next) => {
    if (!redisClient.isOpen) {
        return next();
    }

    const ip = req.ip || req.socket?.remoteAddress || "127.0.0.1";
    const key = `ratelimit:${ip}`;

    try {
        const count = await redisClient.incr(key);
        if (count === 1) {
            await redisClient.expire(key, 60);
        }
        if (count > 120) {
            return res.status(429).json({
                error: "Too many requests. Please try again in a minute."
            });
        }
    } catch (err) {
        console.warn("Rate limit check failed:", err.message);
    }

    next();
};

app.use(cors());
app.use(express.json());

// Initialize MongoDB and Apollo once per server instance before handling requests.
app.use(async (req, res, next) => {
    try {
        await initialize();
        next();
    } catch (error) {
        next(error);
    }
});

app.use(rateLimiter);

// REST API routes
app.use("/api/auth", authRoutes);
app.use("/api/tasks", taskRoutes);

// GraphQL endpoint
app.use("/graphql", (req, res, next) => {
    if (!apolloMiddleware) {
        return next(new Error("GraphQL server is not initialized."));
    }
    return apolloMiddleware(req, res, next);
});

// Health check and root endpoints
app.get("/health", (req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
});

app.get("/", (req, res) => {
    res.send("Task Management API is running");
});

// Return predictable JSON errors rather than an Express HTML error page.
app.use((error, req, res, next) => {
    console.error("Request failed:", error.message);
    if (res.headersSent) {
        return next(error);
    }
    res.status(500).json({ error: "Internal server error" });
});

// Keep local development working; Vercel imports the exported app instead.
if (require.main === module) {
    initialize()
        .then(() => {
            app.listen(PORT, () => {
                console.log(`Server running on port ${PORT}`);
            });
        })
        .catch((error) => {
            console.error("Server startup failed:", error);
            process.exitCode = 1;
        });
}

module.exports = app;
