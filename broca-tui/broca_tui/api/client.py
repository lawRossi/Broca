"""
Generic async HTTP client for Broca REST API.

Uses aiohttp for non-blocking HTTP requests.
"""

import json
from typing import Any, Dict, Optional

import aiohttp

from broca_tui.config import get_config


def _encode_query(params: Dict[str, Any]) -> Dict[str, Any]:
    """把 query 参数收敛成 aiohttp 接受的类型（``str`` / ``int`` / ``float``）。

    aiohttp 的 ``params`` 不收 ``bool``：传 ``True`` 会在发请求**之前**抛
    ``Invalid variable type: value should be str, int or float, got True``，
    调用方只能看到「请求失败」，很难联想到是 query 里一个布尔值。
    布尔统一按 HTTP 惯例写成 ``"true"`` / ``"false"``，其余非数值类型转 ``str``。
    """
    encoded: Dict[str, Any] = {}
    for key, value in params.items():
        if isinstance(value, bool):
            encoded[key] = "true" if value else "false"
        elif isinstance(value, (str, int, float)):
            encoded[key] = value
        elif value is None:
            continue
        else:
            encoded[key] = str(value)
    return encoded


class APIClient:
    """Generic async HTTP client for the Broca REST API."""

    # Default timeout for HTTP requests (seconds)
    DEFAULT_TIMEOUT = 30
    # 附件上传的超时（秒）：50 MB 在慢链路上可能远超默认的 30s，
    # 而上传一旦超时用户只能看到「上传失败」，重试还要再等一遍。
    UPLOAD_TIMEOUT = 300

    def __init__(self, base_url: Optional[str] = None, timeout: Optional[int] = None):
        """Initialize API client.

        Args:
            base_url: Base URL for the REST API. Defaults to config value.
            timeout: Request timeout in seconds. Defaults to 30.
        """
        config = get_config()
        self._base_url = (base_url or config.api_server_url).rstrip("/") + "/api"
        self._timeout = aiohttp.ClientTimeout(total=timeout or self.DEFAULT_TIMEOUT)
        self._session: Optional[aiohttp.ClientSession] = None

    async def _get_session(self) -> aiohttp.ClientSession:
        """Get or create the aiohttp session."""
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession(
                headers={"Content-Type": "application/json"},
                timeout=self._timeout,
            )
        return self._session

    async def _request(
        self,
        method: str,
        path: str,
        params: Optional[Dict[str, Any]] = None,
        data: Optional[Any] = None,
    ) -> Any:
        """Make an HTTP request.

        Args:
            method: HTTP method (GET, POST, PUT, DELETE)
            path: API path (e.g., "/session/sessions")
            params: Query parameters
            data: Request body (will be JSON serialized)

        Returns:
            Parsed JSON response

        Raises:
            aiohttp.ClientError: On HTTP errors
        """
        session = await self._get_session()
        url = f"{self._base_url}{path}"

        kwargs: Dict[str, Any] = {}
        if params:
            kwargs["params"] = _encode_query(params)
        if data is not None:
            kwargs["json"] = data

        async with session.request(method, url, **kwargs) as resp:
            return await self._parse_response(resp, method, path)

    async def _parse_response(self, resp, method: str, path: str) -> Any:
        """把 aiohttp 响应解包成业务数据（错误 → 异常，``{code,msg,data}`` → data）。

        单独一个方法是为了让 multipart 上传（:meth:`_request_multipart`）复用同一套
        错误/信封语义 —— 否则上传路径上的 4xx/5xx 会以「返回了错误 JSON」的形式静静
        混进调用方，表现为「上传失败但界面却说成功」。
        """
        if resp.status >= 400:
            error_text = await resp.text()
            if 400 <= resp.status < 500:
                raise aiohttp.ClientResponseError(
                    resp.request_info, resp.history,
                    status=resp.status,
                    message=f"Client error {resp.status} for {method} {path}: {error_text}",
                    headers=resp.headers,
                )
            else:
                raise aiohttp.ClientResponseError(
                    resp.request_info, resp.history,
                    status=resp.status,
                    message=f"Server error {resp.status} for {method} {path}: {error_text}",
                    headers=resp.headers,
                )
        if resp.status == 204:
            return None
        text = await resp.text()
        if text:
            try:
                result = json.loads(text)
                # Unwrap {code, msg, data} envelope from Broca REST API
                if isinstance(result, dict) and "code" in result:
                    code = result.get("code", 200)
                    if code >= 400:
                        msg = result.get("msg", "Unknown API error")
                        raise aiohttp.ClientResponseError(
                            resp.request_info, resp.history,
                            status=code,
                            message=f"API error {code}: {msg}",
                            headers=resp.headers,
                        )
                    if "data" in result:
                        return result["data"]
                return result
            except json.JSONDecodeError:
                return text
        return None

    async def _request_multipart(
        self,
        path: str,
        *,
        filename: str,
        content: bytes,
        content_type: str,
    ) -> Any:
        """``multipart/form-data`` 上传（``/files/upload`` 专用）。

        为什么不复用 :meth:`_request`：

        1. ``_request`` 只发 JSON，而上传必须走 multipart；
        2. 共享 session 的默认头里写着 ``Content-Type: application/json``，
           aiohttp 见到客户端自带的 ``Content-Type`` 就不再写 multipart 的 boundary，
           上传会被后端当成 JSON 解包 —— 所以这里**开一个干净的一次性 session**。
           上传是低频操作（一次消息最多几个文件），一次性 session 的代价可以忽略。

        测试里 patch 这个方法即可（``tests/test_files_api.py``），无需真联网。
        """
        url = f"{self._base_url}{path}"
        form = aiohttp.FormData()
        form.add_field(
            "file", content, filename=filename, content_type=content_type
        )
        timeout = aiohttp.ClientTimeout(total=self.UPLOAD_TIMEOUT)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.post(url, data=form) as resp:
                return await self._parse_response(resp, "POST", path)

    async def get(self, path: str, params: Optional[Dict[str, Any]] = None) -> Any:
        """GET request."""
        return await self._request("GET", path, params=params)

    async def post(self, path: str, data: Optional[Any] = None) -> Any:
        """POST request."""
        return await self._request("POST", path, data=data)

    async def put(self, path: str, data: Optional[Any] = None) -> Any:
        """PUT request."""
        return await self._request("PUT", path, data=data)

    async def delete(self, path: str, data: Optional[Any] = None) -> Any:
        """DELETE request."""
        return await self._request("DELETE", path, data=data)

    async def close(self):
        """Close the aiohttp session."""
        if self._session and not self._session.closed:
            await self._session.close()

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        await self.close()
