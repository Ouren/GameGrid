using System;
using System.IO;
using System.Text;
using UnityEditor;
using UnityEngine;
using UnityEngine.Networking;

namespace GameGrid.Bridge
{
    [Serializable]
    internal class EndpointInfo
    {
        public string url;
        public string token;
    }

    public class GameGridBridgeWindow : EditorWindow
    {
        private string _status = "Idle";
        private UnityWebRequest _req;

        [MenuItem("Window/GameGrid Bridge")]
        public static void Open() => GetWindow<GameGridBridgeWindow>("GameGrid");

        private static string EndpointPath()
        {
            var appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            return Path.Combine(appData, "GameGrid", "agent-endpoint.json");
        }

        private void OnGUI()
        {
            EditorGUILayout.LabelField("GameGrid Local Bridge (read-only)", EditorStyles.boldLabel);
            if (GUILayout.Button("Check GameGrid Status"))
            {
                CheckStatus();
            }
            EditorGUILayout.HelpBox(_status, MessageType.None);
        }

        private void CheckStatus()
        {
            var path = EndpointPath();
            if (!File.Exists(path))
            {
                _status = "Endpoint not found. Enable Settings > Local agents (MCP) in GameGrid.";
                return;
            }
            var ep = JsonUtility.FromJson<EndpointInfo>(File.ReadAllText(path, Encoding.UTF8));
            if (ep == null || string.IsNullOrEmpty(ep.url) ||
                (!ep.url.StartsWith("http://127.0.0.1") && !ep.url.StartsWith("http://localhost")))
            {
                _status = "Refused non-loopback endpoint URL.";
                return;
            }
            _req?.Dispose();
            _req = UnityWebRequest.Get(ep.url.TrimEnd('/') + "/agent/v1/status");
            _req.SetRequestHeader("Authorization", "Bearer " + ep.token);
            _req.SetRequestHeader("Accept", "application/json");
            var op = _req.SendWebRequest();
            _status = "Querying...";
            op.completed += _ =>
            {
                _status = _req.result == UnityWebRequest.Result.Success
                    ? _req.downloadHandler.text
                    : "HTTP error: " + _req.error;
                Repaint();
            };
        }

        private void OnDisable()
        {
            _req?.Dispose();
            _req = null;
        }
    }
}
