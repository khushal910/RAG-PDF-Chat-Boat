import { Navigate, createBrowserRouter } from "react-router-dom";
import ProtectedRoute from "../components/ProtectedRoute.jsx";
import Chat from "../pages/Chat.jsx";
import ForgotPassword from "../pages/ForgotPassword.jsx";
import GetPdf from "../pages/GetPdf.jsx";
import Home from "../pages/Home.jsx";
import Login from "../pages/Login.jsx";
import Register from "../pages/Register.jsx";

const router = createBrowserRouter([
  {
    path: "/",
    element: <Home />,
  },
  {
    path: "/login",
    element: <Login />,
  },
  {
    path: "/register",
    element: <Register />,
  },
  {
    path: "/forgot-password",
    element: <ForgotPassword />,
  },
  {
    path: "/get-pdf",
    element: (
      <ProtectedRoute>
        <GetPdf />
      </ProtectedRoute>
    ),
  },
  {
    path: "/chat",
    element: (
      <ProtectedRoute>
        <Chat />
      </ProtectedRoute>
    ),
  },
  {
    path: "/history",
    element: <Navigate to="/chat" replace />,
  },
  {
    path: "/chat/:pdf_id",
    element: (
      <ProtectedRoute>
        <Chat />
      </ProtectedRoute>
    ),
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
]);

export default router;
