import Sidebar from '../components/Sidebar';
import ChatArea from '../components/ChatArea';
import { useChat } from '../features/chat/useChat';

export default function DashboardPage({ user, onLogout, theme, toggleTheme }) {
    const chat = useChat(user);

    if (!chat.ready) {
        return <div className="min-h-screen flex items-center justify-center text-gray-500">Loading your chats…</div>;
    }

    const sidebarVisibility = chat.activeContact ? 'hidden md:flex' : 'flex';
    const chatVisibility = chat.activeContact ? 'flex' : 'hidden md:flex';
    const background = theme === 'dark' ? 'dark bg-gray-900' : 'bg-gray-100';

    return (
        <div className={`flex h-screen overflow-hidden ${background}`}>
            <div className={`${sidebarVisibility} w-full md:w-80 flex-col h-full border-r ${theme === 'dark' ? 'border-gray-700' : 'border-gray-200'}`}>
                <Sidebar
                    user={user}
                    contacts={chat.contacts}
                    unreadCounts={chat.unreadCounts}
                    activeContactId={chat.activeContact?.id}
                    onSelectContact={chat.selectContact}
                    onAddContact={chat.addContact}
                    onCreateGroup={chat.createGroup}
                    onLogout={onLogout}
                    theme={theme}
                    toggleTheme={toggleTheme}
                />
            </div>

            <div className={`${chatVisibility} flex-1 h-full flex-col`}>
                <ChatArea
                    activeContact={chat.activeContact}
                    messages={chat.activeMessages}
                    onSendMessage={chat.sendMessage}
                    onSendFile={chat.sendFile}
                    onDeleteMessage={chat.deleteMessage}
                    onClearChat={chat.clearChat}
                    onRenameContact={chat.renameContact}
                    onRetry={chat.retryPeer}
                    myId={user.peerId}
                    connectionStatus={chat.activeStatus}
                    routeInfo={chat.routeInfo}
                    serverStatus={chat.relayStatus}
                    onBack={() => chat.selectContact(null)}
                    theme={theme}
                />
            </div>
        </div>
    );
}
