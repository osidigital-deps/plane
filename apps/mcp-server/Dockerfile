# Plane MCP server (OSI fork). Built on hades by deployments/hades/deploy.sh as plane-mcp:wit-<sha7>.
FROM python:3.12-slim
WORKDIR /app
COPY pyproject.toml README.md LICENSE ./
COPY plane_mcp ./plane_mcp
RUN pip install --no-cache-dir .
EXPOSE 8211
ENV FASTMCP_PORT=8211
ENTRYPOINT ["python", "-m", "plane_mcp"]
CMD ["http"]
